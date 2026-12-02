/** Shared by connection settings and reporting before the full API module can load. */
export const API_BASE_STORAGE_KEY = "rakazo.api_base";
export const PRODUCTION_API = "https://ai.sedabuy.com";
export const LOCAL_API = PRODUCTION_API;
export const DEFAULT_API = process.env.EXPO_PUBLIC_API_URL || PRODUCTION_API;
