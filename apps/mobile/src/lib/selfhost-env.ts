// Metro uses this instead of the upstream profiles (including telemetry configuration).
import { selfhostQAOrigin } from "./selfhost-config"

export const env = { API_URL: selfhostQAOrigin, WEB_URL: selfhostQAOrigin }
export const getEnvProfiles__dangerously = () => ({ prod: env })
