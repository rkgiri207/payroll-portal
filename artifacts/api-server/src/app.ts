import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { pool } from "@workspace/db";
import router from "./routes";
import { logger } from "./lib/logger";
import { staffGate } from "./middlewares/staffGate";
import publicPayslipsRouter from './routes/publicPayslips';
import attendanceWebhookRouter from './routes/attendanceWebhook';

const app: Express = express();
app.set("trust proxy", 1);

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

const appBaseUrl = process.env.APP_BASE_URL;
if (!appBaseUrl) {
  throw new Error("APP_BASE_URL environment variable is required");
}

app.use(cors({
  origin: appBaseUrl,
  credentials: true,
}));

// Attendance webhook: needs the raw body to verify Meta's signature, so it is mounted
// before the JSON parser. Answers 404 unless ATTENDANCE_ENABLED=true.
app.use('/api/attendance/webhook', attendanceWebhookRouter);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// Session store backed by PostgreSQL
const PgSession = connectPgSimple(session);

const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  throw new Error("SESSION_SECRET environment variable is required");
}

app.use(
  session({
    store: new PgSession({
      pool,
      tableName: "sessions",
      createTableIfMissing: true,
    }),
    name: "payroll.sid",
    secret: sessionSecret,
    resave: false,
    rolling: true,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 300_000, // 5 minutes of inactivity
    },
  }),
);

app.use(publicPayslipsRouter);
// Staff logins are limited here, in front of every route.
app.use("/api", staffGate, router);

export default app;
