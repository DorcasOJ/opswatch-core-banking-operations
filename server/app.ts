import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readFile } from "node:fs/promises";
import {
  OpsError,
  type OpsService,
  type ReversalDecision,
  type TxnFilter,
} from "../shared/service.ts";
import { findUser } from "../shared/users.ts";
import type {
  ProviderOutcome,
  Resolution,
  SimSettings,
  TxnStatus,
  TxnType,
  User,
  ValueStatus,
} from "../shared/types.ts";
import { safeEqual, signToken, verifyToken } from "./auth.ts";

export interface Config {
  jwtSecret: string;
  demoPassword: string;
  serviceKey: string;
  allowSimulation: boolean;
  webFile?: string;
}

interface Ctx {
  params: string[];
  query: URLSearchParams;
  body: Record<string, unknown>;
  user: User;
}

type Auth = "public" | "user" | "service";
interface Route {
  method: string;
  pattern: RegExp;
  auth: Auth;
  handle: (c: Ctx) => Promise<unknown>;
}

const MAX_BODY = 10_000;

async function readBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY)
      throw new OpsError(413, "TOO_LARGE", "Request body is too large.");
  }
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    /* handled below */
  }
  throw new OpsError(400, "BAD_JSON", "Body must be a JSON object.");
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const bool = (v: unknown, name: string): boolean => {
  if (typeof v !== "boolean")
    throw new OpsError(400, "BAD_REQUEST", `"${name}" must be true or false.`);
  return v;
};
const num = (v: string | null) =>
  v && Number.isFinite(Number(v)) ? Number(v) : undefined;

export function createApp(ops: OpsService, config: Config) {
  const routes: Route[] = [];
  const simulationOnly = () => {
    if (!config.allowSimulation)
      throw new OpsError(404, "NOT_FOUND", "Simulation is disabled.");
  };
  const add = (
    method: string,
    path: string,
    auth: Auth,
    handle: Route["handle"],
  ) =>
    routes.push({
      method,
      auth,
      handle,
      pattern: new RegExp(`^${path.replaceAll(":id", "([A-Za-z0-9_-]+)")}$`),
    });

  add("GET", "/api/health", "public", async () => ({ status: "ok" }));
  add("POST", "/api/auth/login", "public", async ({ body }) => {
    const user = findUser(str(body.userId));
    if (!user || !safeEqual(str(body.password), config.demoPassword)) {
      throw new OpsError(401, "BAD_CREDENTIALS", "Wrong user or password.");
    }
    return { token: signToken(user.id, config.jwtSecret), user };
  });

  add("GET", "/api/metrics", "user", () => ops.metrics());
  add("GET", "/api/transactions", "user", ({ query }) =>
    ops.listTransactions({
      status: (query.get("status") || undefined) as TxnStatus | undefined,
      type: (query.get("type") || undefined) as TxnType | undefined,
      action: (query.get("action") || undefined) as TxnFilter["action"],
      search: query.get("search") || undefined,
      limit: num(query.get("limit")),
      offset: num(query.get("offset")),
    }),
  );
  add("GET", "/api/transactions/:id", "user", ({ params }) =>
    ops.investigate(params[0]!),
  );
  add(
    "POST",
    "/api/transactions/:id/requery",
    "user",
    ({ user, params, body }) => {
      // Forcing the provider's answer is a demo feature.
      if (body.scenario) simulationOnly();
      return ops.requery(
        user,
        params[0]!,
        (str(body.scenario) || undefined) as ProviderOutcome | undefined,
      );
    },
  );
  add(
    "POST",
    "/api/transactions/:id/evidence",
    "user",
    ({ user, params, body }) =>
      ops.recordEvidence(
        user,
        params[0]!,
        str(body.valueStatus) as ValueStatus,
        str(body.note),
        typeof body.deliveredKobo === "number" ? body.deliveredKobo : undefined,
      ),
  );
  add(
    "POST",
    "/api/transactions/:id/reversals",
    "user",
    ({ user, params, body }) =>
      ops.requestReversal(user, params[0]!, str(body.reason)),
  );
  add("POST", "/api/reversals/:id/decision", "user", ({ user, params, body }) =>
    ops.decideReversal(
      user,
      params[0]!,
      str(body.decision) as ReversalDecision,
      str(body.note),
      body.override === undefined ? false : bool(body.override, "override"),
    ),
  );
  add("POST", "/api/reversals/:id/response", "user", ({ user, params, body }) =>
    ops.respondToQuestion(user, params[0]!, str(body.note)),
  );

  add("GET", "/api/reconciliation", "user", () => ops.reconciliation());
  add("GET", "/api/reconciliation/:id", "user", ({ params }) =>
    ops.exceptionDetail(params[0]!),
  );
  add("POST", "/api/reconciliation/run", "user", async ({ user }) => {
    if (user.role === "AUDITOR")
      throw new OpsError(403, "FORBIDDEN", "Auditors have read-only access.");
    return ops.runReconciliation();
  });
  add(
    "POST",
    "/api/exceptions/:id/proposal",
    "user",
    ({ user, params, body }) =>
      ops.proposeResolution(
        user,
        params[0]!,
        str(body.resolution) as Resolution,
        str(body.note),
      ),
  );
  add(
    "POST",
    "/api/exceptions/:id/decision",
    "user",
    ({ user, params, body }) =>
      ops.decideResolution(
        user,
        params[0]!,
        bool(body.approve, "approve"),
        str(body.note),
      ),
  );

  add("GET", "/api/api-health", "user", () => ops.apiHealth());
  add("GET", "/api/alerts", "user", ({ query }) =>
    ops.listAlerts({
      includeResolved: query.get("includeResolved") === "true",
    }),
  );
  add("POST", "/api/alerts/:id/acknowledge", "user", ({ user, params, body }) =>
    ops.acknowledgeAlert(user, params[0]!, {
      comment: str(body.comment),
      ownerId: str(body.ownerId) || undefined,
    }),
  );
  add("POST", "/api/alerts/:id/assign", "user", ({ user, params, body }) =>
    ops.assignAlert(user, params[0]!, str(body.ownerId)),
  );
  add("GET", "/api/notifications", "user", () => ops.listNotifications());
  add("GET", "/api/audit", "user", ({ user, query }) =>
    ops.listAudit(user, {
      entityId: query.get("entityId") || undefined,
      actorId: query.get("actorId") || undefined,
      limit: num(query.get("limit")),
    }),
  );
  add("GET", "/api/simulator", "user", async () => ({
    ...(await ops.simulator()),
    available: config.allowSimulation,
  }));
  add("POST", "/api/simulator", "user", ({ user, body }) => {
    simulationOnly();
    return ops.updateSimulator(user, body as Partial<SimSettings>);
  });
  add("POST", "/api/simulate/incident", "user", ({ user }) => {
    simulationOnly();
    return ops.simulateIncident(user);
  });

  // Machine-to-machine routes for n8n.
  add("GET", "/api/automation/notifications", "service", () =>
    ops.pendingNotifications(),
  );
  add(
    "POST",
    "/api/automation/notifications/:id/sent",
    "service",
    ({ params }) => ops.markSent(params[0]!),
  );

  function send(res: ServerResponse, status: number, data: unknown) {
    res.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(JSON.stringify(data));
  }

  async function authenticate(req: IncomingMessage, auth: Auth): Promise<User> {
    if (auth === "public") return undefined as unknown as User;
    if (auth === "service") {
      if (!safeEqual(str(req.headers["x-service-key"]), config.serviceKey))
        throw new OpsError(401, "UNAUTHORIZED", "Invalid service key.");
      return undefined as unknown as User;
    }
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const id = verifyToken(token, config.jwtSecret);
    const user = id ? findUser(id) : undefined;
    if (!user) throw new OpsError(401, "UNAUTHORIZED", "Sign in to continue.");
    return user;
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/" && config.webFile) {
        const page = (await readFile(config.webFile, "utf8")).replace(
          "<!--mode-->",
          "<script>window.OPS_API=true</script>",
        );
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "x-frame-options": "DENY",
        });
        res.end(page);
        return;
      }
      for (const route of routes) {
        const match =
          route.method === req.method ? route.pattern.exec(url.pathname) : null;
        if (!match) continue;
        const user = await authenticate(req, route.auth);
        const body = req.method === "POST" ? await readBody(req) : {};
        send(
          res,
          200,
          await route.handle({
            params: match.slice(1),
            query: url.searchParams,
            body,
            user,
          }),
        );
        return;
      }
      send(res, 404, {
        error: { code: "NOT_FOUND", message: "No such endpoint." },
      });
    } catch (e) {
      if (e instanceof OpsError)
        return send(res, e.status, {
          error: { code: e.code, message: e.message },
        });
      if ((e as { code?: string }).code === "23505")
        return send(res, 409, {
          error: { code: "CONFLICT", message: "That change was already made." },
        });
      console.error(e);
      send(res, 500, {
        error: { code: "INTERNAL", message: "Something went wrong." },
      });
    }
  });
}
