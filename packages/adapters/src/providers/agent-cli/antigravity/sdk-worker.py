#!/usr/bin/env python3
"""Isolated worker for the official `google-antigravity` Python SDK.

Reads one JSON request on stdin and emits documented NDJSON events (`init`, `step_update`,
`result`) on stdout. Never reads or exports secrets on its own: credentials come only from the
caller's environment (`GEMINI_API_KEY` or Google Cloud ADC when `vertex=True`).
"""

from __future__ import annotations

import asyncio
import importlib.metadata
import json
import os
import re
import sys
import time
from typing import Any


def emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def handle_probe() -> int:
    try:
        import google.antigravity  # noqa: F401
        version = importlib.metadata.version("google-antigravity")
    except Exception as exc:
        emit({"ok": False, "installed": False, "error": str(exc)})
        return 1

    has_api_key = bool(os.environ.get("GEMINI_API_KEY", "").strip())
    has_vertex = bool(
        os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").lower() == "true"
        and os.environ.get("GOOGLE_CLOUD_PROJECT", "").strip()
    )
    auth_method = "api-key" if has_api_key else ("adc" if has_vertex else "none")
    emit(
        {
            "ok": True,
            "installed": True,
            "version": version,
            "authenticated": auth_method != "none",
            "auth_method": auth_method,
        }
    )
    return 0


def build_policies(access: str, workspace: str, blocked_patterns: list[dict[str, str]]) -> list[Any]:
    from google.antigravity import types
    from google.antigravity.hooks import policy

    compiled = [(re.compile(item["pattern"]), item["reason"]) for item in blocked_patterns]

    def is_owner_command(args: dict[str, Any]) -> bool:
        cmd = str(args.get("CommandLine") or args.get("command") or "")
        return any(pattern.search(cmd) for pattern, _ in compiled)

    policies: list[Any] = [
        policy.deny_all(),
        *policy.workspace_only([workspace]),
    ]
    for tool in types.BuiltinTools.read_only():
        policies.append(policy.allow(tool.value))
    for tool in (
        types.BuiltinTools.LIST_DIRECTORY,
        types.BuiltinTools.SEARCH_DIRECTORY,
        types.BuiltinTools.FIND_FILE,
    ):
        policies.append(policy.allow(tool.value))

    if access == "edit-workspace":
        for tool in (
            types.BuiltinTools.CREATE_FILE,
            types.BuiltinTools.EDIT_FILE,
        ):
            policies.append(policy.allow(tool.value))
        policies.append(policy.allow(types.BuiltinTools.RUN_COMMAND.value))
        policies.append(
            policy.deny(
                types.BuiltinTools.RUN_COMMAND.value,
                when=is_owner_command,
                name="owner_approval_required",
                reason="This command requires the owner's approval.",
            )
        )
    return policies


async def handle_run(req: dict[str, Any]) -> int:
    from google.antigravity import Agent, LocalAgentConfig, types

    workspace = str(req["workspace"])
    prompt = str(req["prompt"])
    access = str(req.get("access", "read-only"))
    model = req.get("model")
    if model == "auto":
        model = None
    blocked_patterns = list(req.get("blocked_patterns") or [])
    vertex = bool(req.get("vertex", False))
    project = req.get("project")
    location = req.get("location")
    save_dir = req.get("save_dir")
    conversation_id = req.get("conversation_id")
    system_instructions = req.get("system_instructions")

    config_kwargs: dict[str, Any] = {
        "workspaces": [workspace],
        "policies": build_policies(access, workspace, blocked_patterns),
    }
    if system_instructions:
        config_kwargs["system_instructions"] = str(system_instructions)
    if model:
        config_kwargs["model"] = str(model)
    if vertex:
        config_kwargs["vertex"] = True
        if project:
            config_kwargs["project"] = str(project)
        if location:
            config_kwargs["location"] = str(location)
    if save_dir:
        config_kwargs["save_dir"] = str(save_dir)
    if conversation_id:
        config_kwargs["conversation_id"] = str(conversation_id)

    config = LocalAgentConfig(**config_kwargs)
    started = time.monotonic()
    step_index = 0
    response_parts: list[str] = []
    status = "SUCCESS"
    error_message: str | None = None
    conv_id: str | None = conversation_id
    usage_dict: dict[str, int] | None = None

    async with Agent(config) as agent:
        emit(
            {
                "event": "init",
                "conversation_id": agent.conversation_id or conv_id,
                "init": {
                    "cwd": workspace,
                    "permission_mode": access,
                    "model": model or "auto",
                },
            }
        )
        chat_response = await agent.chat(prompt)

        async def watch_cancel() -> None:
            loop = asyncio.get_running_loop()
            while True:
                line = await loop.run_in_executor(None, sys.stdin.readline)
                if not line:
                    return
                try:
                    cmd = json.loads(line)
                except Exception:
                    continue
                if isinstance(cmd, dict) and cmd.get("event") == "cancel":
                    await chat_response.cancel()
                    return

        cancel_task = asyncio.create_task(watch_cancel())
        try:
            async for chunk in chat_response.chunks:
                conv_id = agent.conversation_id or conv_id
                if isinstance(chunk, types.Text):
                    response_parts.append(chunk.text)
                    emit(
                        {
                            "event": "step_update",
                            "step_update": {
                                "conversation_id": conv_id,
                                "step_index": step_index,
                                "state": "ACTIVE",
                                "step_type": "agent_response",
                                "text_delta": chunk.text,
                            },
                        }
                    )
                    step_index += 1
                elif isinstance(chunk, types.ToolCall):
                    emit(
                        {
                            "event": "step_update",
                            "step_update": {
                                "conversation_id": conv_id,
                                "step_index": step_index,
                                "state": "ACTIVE",
                                "step_type": "tool",
                                "tool_name": chunk.name,
                                "tool_info": {"name": chunk.name, "parameters": dict(chunk.args or {})},
                            },
                        }
                    )
                    step_index += 1
                elif isinstance(chunk, types.ToolResult):
                    emit(
                        {
                            "event": "step_update",
                            "step_update": {
                                "conversation_id": conv_id,
                                "step_index": step_index,
                                "state": "DONE",
                                "step_type": "tool",
                                "tool_name": chunk.name,
                                "tool_info": {
                                    "name": chunk.name,
                                    "output": chunk.result,
                                    "error": {"message": str(chunk.error)} if chunk.error else None,
                                },
                            },
                        }
                    )
                    step_index += 1
        except asyncio.CancelledError:
            status = "CANCELED"
        except Exception as exc:
            status = "ERROR"
            error_message = str(exc)
        finally:
            cancel_task.cancel()

        usage = chat_response.usage_metadata
        if usage is not None:
            usage_dict = {
                "input_tokens": int(usage.prompt_token_count or 0),
                "output_tokens": int(usage.candidates_token_count or 0),
                "thinking_tokens": int(usage.thoughts_token_count or 0),
                "cache_read_tokens": int(usage.cached_content_token_count or 0),
                "total_tokens": int(usage.total_token_count or 0),
            }
        conv_id = agent.conversation_id or conv_id

    emit(
        {
            "event": "result",
            "result": {
                "conversation_id": conv_id,
                "status": status,
                "response": "".join(response_parts),
                "error": error_message,
                "duration_seconds": round(time.monotonic() - started, 3),
                "num_turns": 1,
                "usage": usage_dict,
            },
        }
    )
    return 0 if status == "SUCCESS" else 1


def main() -> int:
    mode = sys.argv[1] if len(sys.argv) > 1 else "probe"
    if mode == "probe":
        return handle_probe()
    if mode == "run":
        raw = sys.stdin.readline()
        if not raw:
            emit({"event": "result", "result": {"status": "ERROR", "error": "Missing request payload."}})
            return 1
        req = json.loads(raw)
        return asyncio.run(handle_run(req))
    emit({"ok": False, "error": f"Unknown mode: {mode}"})
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
