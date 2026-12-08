import { Trans, useLingui } from "@lingui/react/macro";
import type { AdminServerUpdateOutcome, AdminServerUpdateResult } from "@rakazo/contracts";
import { Button, buttonVariants, SectionHeading } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, RefreshCw } from "lucide-react";
import { Link, Navigate } from "react-router-dom";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Notice } from "../../components/Notice";
import { PageLoading } from "../../components/PageLoading";
import { SettingsCard } from "../../components/settings/SettingsRows";
import { WindowChrome } from "../../components/WindowChrome";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorDetails } from "../../lib/query/user-error";
import { useEventListener } from "../../lib/use-event-listener";

function formatShortRef(tag: string | null, commit: string | null): string | null {
  if (tag?.startsWith("sha-")) return tag.slice(0, 11);
  if (tag) return tag;
  if (commit) return commit.slice(0, 7);
  return null;
}

function formatDateTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString();
}

function StatusLabel({ status }: { status: AdminServerUpdateOutcome }) {
  switch (status) {
    case "queued":
      return <Trans>Queued</Trans>;
    case "running":
      return <Trans>Updating</Trans>;
    case "succeeded":
      return <Trans>Succeeded</Trans>;
    case "rolled_back":
      return <Trans>Rolled back</Trans>;
    case "failed":
      return <Trans>Failed</Trans>;
  }
}

function statusTone(status: AdminServerUpdateOutcome): "success" | "warning" | "error" {
  if (status === "failed") return "error";
  if (status === "rolled_back") return "warning";
  return "success";
}

function LastUpdateSection({ update }: { update: AdminServerUpdateResult }) {
  const { t } = useLingui();
  const started = formatDateTime(update.startedAt);
  const finished = formatDateTime(update.finishedAt);
  const fromLabel = update.fromVersion ?? update.fromTag ?? t`Unknown`;
  const toLabel = update.toVersion ?? update.toTag ?? t`Pending`;

  return (
    <section className="mt-6">
      <SectionHeading>
        <Trans>Last update</Trans>
      </SectionHeading>
      <SettingsCard>
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body font-medium text-foreground">
              {fromLabel} → {toLabel}
            </span>
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-caption font-medium text-foreground">
              <StatusLabel status={update.status} />
            </span>
          </div>

          {update.message ? (
            <Notice tone={statusTone(update.status)}>{update.message}</Notice>
          ) : null}

          <dl className="grid grid-cols-1 gap-2 text-caption text-muted-foreground sm:grid-cols-2">
            {update.startedBy ? (
              <div>
                <dt className="font-medium text-foreground">
                  <Trans>Started by</Trans>
                </dt>
                <dd>{update.startedBy.email}</dd>
              </div>
            ) : null}
            {started ? (
              <div>
                <dt className="font-medium text-foreground">
                  <Trans>Started</Trans>
                </dt>
                <dd>{started}</dd>
              </div>
            ) : null}
            {finished ? (
              <div>
                <dt className="font-medium text-foreground">
                  <Trans>Finished</Trans>
                </dt>
                <dd>{finished}</dd>
              </div>
            ) : null}
            {update.backupPath ? (
              <div className="sm:col-span-2">
                <dt className="font-medium text-foreground">
                  <Trans>Database backup</Trans>
                </dt>
                <dd className="break-all font-mono text-xs">{update.backupPath}</dd>
              </div>
            ) : null}
          </dl>

          {update.steps.length > 0 ? (
            <details className="text-caption text-muted-foreground">
              <summary className="cursor-pointer font-medium text-foreground">
                <Trans>Steps ({update.steps.length})</Trans>
              </summary>
              <ul className="mt-2 space-y-1.5">
                {update.steps.map((step, index) => (
                  <li key={`${step.id}-${index}`} className="rounded border px-2.5 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{step.label}</span>
                      <span>{step.ok ? t`OK` : t`Failed`}</span>
                    </div>
                    {!step.ok && step.output ? (
                      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-xs">
                        {step.output}
                      </pre>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      </SettingsCard>
    </section>
  );
}

export function AdminUpdatesPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const me = useQuery(queries.me.queryOptions());
  const statusQuery = useQuery({
    ...queries.adminUpdates.status.queryOptions(),
    enabled: me.data?.isAdmin === true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });

  useEventListener(window, "online", () => {
    if (me.data?.isAdmin) void statusQuery.refetch();
  });

  const startUpdate = useSave<void, unknown>({
    save: (_input, rpc) => rpc.adminUpdates.start({}),
    stale: [queries.adminUpdates.status.queryKey()],
    failed: t`Could not start server update`,
  });

  if (me.isPending) return <PageLoading />;
  if (me.data && !me.data.isAdmin) return <Navigate to="/app" replace />;

  const data = statusQuery.data;
  const installedRef = data ? formatShortRef(data.installedTag, data.installedCommit) : null;
  const latest = data?.latestRelease ?? null;
  const isRunning = Boolean(data?.running || startUpdate.pending);
  const canUpdate = Boolean(data?.configured && data.updateAvailable && !isRunning);

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <WindowChrome />
      <header className="flex items-center gap-3 border-b px-4 py-3">
        <Link
          to="/admin"
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          aria-label={t`Back`}
        >
          <ChevronLeft className="rtl:rotate-180" />
        </Link>
        <SectionHeading as="h2" variant="title" className="mb-0 flex-1">
          <Trans>Server updates</Trans>
        </SectionHeading>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t`Refresh`}
          disabled={statusQuery.isFetching}
          onClick={() => void statusQuery.refetch()}
        >
          <RefreshCw className={statusQuery.isFetching ? "animate-spin" : undefined} size={16} />
        </Button>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-6">
          {me.isLoadingError ? (
            <ErrorNotice error={errorDetails(me.error, t`Could not check admin access`)}>
              <Button
                variant="outline"
                size="sm"
                disabled={me.isFetching}
                onClick={() => void me.refetch()}
              >
                <Trans>Retry</Trans>
              </Button>
            </ErrorNotice>
          ) : statusQuery.isPending ? (
            <PageLoading />
          ) : statusQuery.isError ? (
            <ErrorNotice error={errorDetails(statusQuery.error, t`Could not load update status`)}>
              <Button
                variant="outline"
                size="sm"
                disabled={statusQuery.isFetching}
                onClick={() => void statusQuery.refetch()}
              >
                <Trans>Retry</Trans>
              </Button>
            </ErrorNotice>
          ) : data ? (
            <>
              {!data.configured && data.unavailableReason ? (
                <Notice tone="warning" className="mb-4">
                  {data.unavailableReason}
                </Notice>
              ) : null}

              <section>
                <SectionHeading>
                  <Trans>Release</Trans>
                </SectionHeading>
                <SettingsCard>
                  <div className="space-y-4 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <dt className="text-caption text-muted-foreground">
                            <Trans>Installed version</Trans>
                          </dt>
                          <dd className="text-body font-medium text-foreground">
                            {data.installedVersion}
                            {installedRef ? (
                              <span className="ml-1.5 font-mono text-caption text-muted-foreground">
                                ({installedRef})
                              </span>
                            ) : null}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-caption text-muted-foreground">
                            <Trans>Latest approved release</Trans>
                          </dt>
                          <dd className="text-body font-medium text-foreground">
                            {latest ? latest.tag : t`Unavailable`}
                          </dd>
                        </div>
                      </dl>
                      <Button disabled={!canUpdate} onClick={() => startUpdate.run(undefined)}>
                        {isRunning ? <Trans>Updating…</Trans> : <Trans>Update now</Trans>}
                      </Button>
                    </div>

                    {latest?.notes ? (
                      <div className="border-t pt-3">
                        <p className="text-caption font-medium text-muted-foreground">
                          <Trans>Release notes</Trans>
                        </p>
                        <pre className="mt-1.5 max-h-60 overflow-auto whitespace-pre-wrap font-sans text-body text-foreground">
                          {latest.notes}
                        </pre>
                      </div>
                    ) : null}
                  </div>
                </SettingsCard>
              </section>

              {data.lastUpdate ? <LastUpdateSection update={data.lastUpdate} /> : null}
            </>
          ) : null}
        </div>
      </main>
    </div>
  );
}
