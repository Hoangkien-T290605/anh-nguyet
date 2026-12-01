const LOCAL_DEVELOPMENT_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function parseAllowedOrigins(value = "") {
  const origins = new Set();
  for (const candidate of value.split(",").map((origin) => origin.trim()).filter(Boolean)) {
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error(`CORS_ALLOWED_ORIGINS contains an invalid origin: ${candidate}`);
    }

    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.origin !== candidate
    ) {
      throw new Error(`CORS_ALLOWED_ORIGINS must contain origins without paths: ${candidate}`);
    }
    origins.add(parsed.origin);
  }
  return origins;
}

function isAllowedCorsOrigin(origin, allowedOrigins, isProduction) {
  if (!origin || allowedOrigins.has(origin)) return true;
  if (isProduction) return false;

  try {
    const parsed = new URL(origin);
    return (
      ["http:", "https:"].includes(parsed.protocol) &&
      LOCAL_DEVELOPMENT_HOSTS.has(parsed.hostname)
    );
  } catch {
    return false;
  }
}

module.exports = { isAllowedCorsOrigin, parseAllowedOrigins };
