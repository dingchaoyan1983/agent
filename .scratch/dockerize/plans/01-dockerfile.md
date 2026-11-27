# 01: 项目 Dockerfile 与 /health 接口

**Goal:** 为 bv-agent 提供可构建、可运行的 Docker 镜像：监听地址可配置，提供不鉴权的 `GET /health` 存活接口，容器以非 root 用户运行，数据持久化到 `/app/data`，密钥不进入镜像。

**Architecture:** 三处最小代码改动：`config.ts` 新增 `HOST`（默认 `127.0.0.1`，保持本地开发行为），`server.ts` 使用该值监听，`app.ts` 在鉴权路由之前注册 `/health`。镜像基于 `node:24-alpine`，多阶段构建：`deps` 阶段用 `pnpm install --frozen-lockfile --prod` 只安装生产依赖；运行阶段只复制 `node_modules`、`package.json` 与 `src/`，用 Node 24 原生类型剥离直接运行 `src/server.ts`，不依赖 `tsx`。`Dockerfile` 内置 `HEALTHCHECK`，调用 `/health`。

**Tech Stack:** Docker（`node:24-alpine`）、pnpm（版本见未决问题 1）、TypeScript、Koa、Vitest。

**Spec:** 对话中 grilling 的决定（Q1–Q12，全部按推荐，Q3 选 `node:24-alpine`）。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 监听地址：`HOST` 默认 `127.0.0.1`，只在镜像内设为 `0.0.0.0`。不使用 `network_mode: host`。
- 运行方式：`node src/server.ts`（Node 24 原生类型剥离），不新增 `tsc` 构建配置，不依赖 `tsx`。
- 多阶段：`deps` 阶段安装生产依赖；运行阶段不含 `tsx`、TypeScript、vitest 等开发依赖，也不含测试与文档。
- 基础镜像：`node:24-alpine`。`store.ts` 使用内置 `node:sqlite`，无原生模块，alpine 可用。
- 数据：`DATA_DIR=/app/data`，镜像不声明 `VOLUME`，运行时由调用方挂载。
- 密钥：`BACKEND_ME_URL`、`PUBLIC_BASE_URL`、`TOKEN_KEY`、`MODEL_PROVIDER`、`MODEL_ID` 不写入镜像，运行时用 `--env-file` 注入。`.dockerignore` 排除 `.env*` 与 `data/`。
- 健康检查：`GET /health` 返回 `200 {"status":"ok"}`，不鉴权，不检查外部依赖或数据库。
- 运行用户：镜像内 `node` 用户（非 root）。`/app/data` 归 `node` 所有。
- 镜像构建不执行 `typecheck` 或 `test`。
- 交付物只包括 `Dockerfile` 与 `.dockerignore`，不新增 `docker-compose.yml`，不改 `README`。
- 不修改 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`tsconfig.json`。
- 领域模型：`CONTEXT.md` 与 ADR 不需要改动。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/config.test.ts`
- `pnpm vitest run src/app.test.ts`
- `pnpm test`（最后一个任务执行全量）

---

## Task 1: 可配置的监听地址 HOST

**Files:**

- Modify: `src/config.ts:8-9`
- Modify: `src/config.test.ts:12-17`
- Modify: `src/server.ts:47-48`

**Interfaces:**

- Produces: `Config.HOST: string`（默认 `"127.0.0.1"`）。`server.ts` 使用它监听，Task 3 的镜像通过环境变量 `HOST=0.0.0.0` 使用它。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/config.test.ts`

- [ ] **Step 1: 写失败的行为测试**

在 `src/config.test.ts` 的 `parses required values and applies defaults` 之后加入：

```ts
  it("defaults HOST to 127.0.0.1 and accepts an override", () => {
    expect(loadConfig(valid).HOST).toBe("127.0.0.1");
    expect(loadConfig({ ...valid, HOST: "0.0.0.0" }).HOST).toBe("0.0.0.0");
  });
```

Expected: 新用例失败，原因是 `HOST` 尚未定义（`undefined`）。

- [ ] **Step 2: 运行测试确认红灯**

```bash
pnpm vitest run src/config.test.ts
```

Expected: 新用例失败，其余用例通过。

- [ ] **Step 3: 添加最小实现**

在 `src/config.ts` 的 `PORT` 行之后加入：

```ts
    HOST: z.string().min(1).default("127.0.0.1"),
```

在 `src/server.ts` 中把监听调用改为：

```ts
const server = app.listen(config.PORT, config.HOST, () => {
  console.log(`bv-agent listening on http://${config.HOST}:${config.PORT}`);
});
```

Expected: 只改变监听地址的来源，本地默认行为不变。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run src/config.test.ts
pnpm typecheck
```

Expected: 两条命令都通过。

---

## Task 2: 不鉴权的 GET /health

**Files:**

- Modify: `src/app.ts:47`（在 `router.post("/workspace", ...)` 之前）
- Test: `src/app.test.ts:175`（在文件末尾 `describe("routes")` 内新增用例）

**Interfaces:**

- Produces: `GET /health` → `200` 且 body 为 `{ status: "ok" }`，不经过 `requireUser`。Task 3 的 `HEALTHCHECK` 使用它。

**Checks:**

- `pnpm vitest run src/app.test.ts`
- `pnpm typecheck`

- [ ] **Step 1: 写失败的行为测试**

在 `src/app.test.ts` 的 `describe("routes")` 中、第一个用例之前加入：

```ts
  it("serves /health without a token", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "ok" });
    });
  });
```

Expected: 新用例失败，返回 `404`，因为路由尚不存在。

- [ ] **Step 2: 运行测试确认红灯**

```bash
pnpm vitest run src/app.test.ts
```

Expected: `serves /health without a token` 失败，原因是状态码为 `404`。其余用例通过。

- [ ] **Step 3: 添加最小实现**

在 `src/app.ts` 的 `const auth = requireUser(deps.verify);` 之后、`router.post("/workspace", ...)` 之前加入：

```ts
  router.get("/health", (ctx) => {
    ctx.body = { status: "ok" };
  });
```

Expected: `/health` 不挂 `auth` 中间件，其余路由不变。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run src/app.test.ts
pnpm typecheck
```

Expected: 两条命令都通过。

---

## Task 3: Dockerfile、.dockerignore 与镜像验证

**Files:**

- Create: `Dockerfile`
- Create: `.dockerignore`

**Interfaces:**

- Consumes: `HOST`（Task 1）、`GET /health`（Task 2）、环境变量 `PORT`、`DATA_DIR`。
- Produces: 镜像 `bv-agent:dev`，运行命令 `node src/server.ts`，暴露端口 `4400`。

**Checks:**

- `docker build -t bv-agent:dev .`
- `pnpm test`（全量，本任务是最后一个任务）

- [ ] **Step 1: 确认 pnpm 版本**

已确认 `PNPM_VERSION=12.23.0`，来源是 `node_modules/.modules.yaml` 中记录的 `packageManager`（上次安装所用版本）。与 `lockfileVersion: '9.0'` 和 `allowBuilds` 兼容。

- [ ] **Step 2: 创建 `.dockerignore`**

```gitignore
node_modules
data
.env
.env.*
.git
.scratch
```

Expected: 构建上下文不包含本地依赖、数据库、密钥和 git 历史。

- [ ] **Step 3: 创建 `Dockerfile`**

```dockerfile
FROM node:24-alpine AS deps

ARG PNPM_VERSION=12.23.0
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

FROM node:24-alpine

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY skills ./skills

ENV HOST=0.0.0.0 \
    PORT=4400 \
    DATA_DIR=/app/data

RUN mkdir -p /app/data && chown node:node /app/data
USER node

EXPOSE 4400

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:${PORT}/health || exit 1

CMD ["node", "src/server.ts"]
```

Expected: 运行阶段不含 `tsx` 与开发依赖。`pnpm-workspace.yaml` 保留在 `deps` 阶段，与 lockfile 的 pnpm 设置保持一致。

- [ ] **Step 4: 构建镜像**

```bash
docker build -t bv-agent:dev .
```

Expected: 构建成功，且日志中没有 `pnpm install` 的 lockfile 错误。

- [ ] **Step 5: 启动容器并检查日志**

准备一个仅用于本地验证的 `local.env` 文件，写入 `BACKEND_ME_URL`、`PUBLIC_BASE_URL`、`TOKEN_KEY`、`MODEL_PROVIDER`、`MODEL_ID` 五个必填变量，然后运行：

```bash
docker run --rm -d --name bv-agent-test -p 4400:4400 --env-file ./local.env -v bv-agent-data:/app/data bv-agent:dev
docker logs bv-agent-test
```

Expected: 日志包含 `bv-agent listening on http://0.0.0.0:4400`。

- [ ] **Step 6: 验证健康检查与运行用户**

```bash
curl http://localhost:4400/health
docker exec bv-agent-test whoami
docker inspect --format "{{.State.Health.Status}}" bv-agent-test
```

Expected: `curl` 返回 `{"status":"ok"}`；`whoami` 输出 `node`；启动约 40 秒后健康状态为 `healthy`。

- [ ] **Step 7: 验证数据持久化与镜像不含密钥**

```bash
docker exec bv-agent-test ls /app/data
docker run --rm bv-agent:dev ls -A /app
```

Expected: `/app/data` 中出现 `bv-agent.db` 与 `sessions.db`；`/app` 中没有 `.env*`，也没有 `data` 目录中的数据库文件。

- [ ] **Step 8: 验证信号处理**

```bash
docker stop bv-agent-test
```

Expected: 命令在约 1 秒内返回，日志出现 shutdown 相关输出，不会等待满 10 秒后被强杀。若耗时约 10 秒，检查 `server.ts` 的 `SIGTERM` 处理是否执行，并在 `docker run` 中加 `--init` 复验。

---

## 计划修订

- **2026-11-27**：用户选择方案 B，运行方式从 `tsx` 改为 Node 24 原生类型剥离，并改为多阶段构建。依据：本机已验证 `node src/server.ts` 启动并返回 `/health`，`pnpm install --frozen-lockfile --prod` 在临时目录验证通过，`tsx` 不进入生产依赖。不改 `package.json`、`pnpm-lock.yaml`、`tsconfig.json`。
- **2026-11-27（审查修订）**：规格审查发现运行镜像会带入测试文件，`.dockerignore` 增加 `**/*.test.ts` 与 `*.env`。标准审查发现 `POST /workspace` 依赖的全局 Skill 目录 `skills/`（`src/server.ts` 中的 `skillsDir`）未被复制，Dockerfile 增加 `COPY skills ./skills`。两处都是计划约束的落实，不改变功能。
- **本批不做 Docker 验证**：用户确认当前没有 Docker，构建与运行验证跳过，提交说明中注明。

## 假设与未决问题

1. **pnpm 版本**：已确定为 `12.23.0`（见 Task 3 Step 1）。
2. **Docker 环境**：本机 Docker 客户端为 `20.10.21`，daemon 启动后未就绪。Task 3 的 Step 4 至 Step 8 需要 Docker Desktop 可用。
3. **Windows 上的挂载权限**：Step 5 使用命名卷。若改用 Windows 的 bind mount，`node` 用户可能无法写入，需要另行处理。
4. **已知缺口（不在本计划内）**：Node 直接运行时的信号处理需要 Step 8 验证；`HEALTHCHECK` 读取容器内的 `PORT`，运行时改 `PORT` 时它会跟随变化；没有 `docker-compose.yml`，也没有更新 `README`。
