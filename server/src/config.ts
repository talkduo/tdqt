export const config = {
  host: process.env.HOST || "0.0.0.0",
  port: Number(process.env.PORT || 3000),
  databaseUrl:
    process.env.DATABASE_URL || "postgres://tdqt:tdqt@127.0.0.1:5432/tdqt",
  logLevel: process.env.LOG_LEVEL || "info",
};
