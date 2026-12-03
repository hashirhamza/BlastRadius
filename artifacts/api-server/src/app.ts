import express, { type Express, type ErrorRequestHandler } from "express";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use((req, res, next) => {
  if (["POST", "PATCH", "DELETE"].includes(req.method) && req.headers["sec-fetch-site"] === "cross-site") {
    res.status(403).json({ error: "Cross-site writes are not allowed." });
    return;
  }
  next();
});
app.use(express.json({ limit: "350kb" }));

app.use("/api", router);
const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = err?.type === "entity.too.large" ? 413 : err instanceof SyntaxError ? 400 : 500;
  // Do not log raw errors/body: users may supply a temporary GitHub token.
  logger.error({ status }, "Request failed");
  res.status(status).json({ error: status === 413 ? "Input too large. Paste a manifest under 200 KB." : "Request could not be completed." });
};
app.use(errorHandler);

export default app;
