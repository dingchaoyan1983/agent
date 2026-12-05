# opencode-agent

opencode-agent 是一个对话式 Agent网关，由于agent的server端部署，然后通过server端agent，通过自己的mcp对自己的资源做各种操作，和集成公司内部的知识库。它为每个用户管理独立的 Workspace 和 Session，并提供 MCP Server 管理、OAuth 授权、附件与实时事件流等能力。Agent 由 Host 驱动，目前使用 OpenCode SDK。

## 功能

- 按用户隔离 Workspace、对话 Session 和 MCP 授权凭据。
- 通过后端 `/me` 接口验证用户身份。
- 支持全局及个人远程 MCP Server；每次 Run 前按用户授权状态接入工具。
- 支持 Session 消息历史、SSE 事件、Form 问答、附件和中断运行。
- 内置 React Playground，便于本地联调。

## 环境要求

- Node.js 24 或更高版本
- pnpm 8.15.9（可通过 Corepack 启用）
- 一个可用的 DMX API Key
- 一个能返回本项目约定用户信息的身份验证接口

## 配置

服务通过环境变量配置：

| 变量 | 必需 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `BACKEND_ME_URL` | 是 | — | 身份验证接口 URL。网关会将 `Admin-Token` Cookie 转发至此接口。 |
| `PUBLIC_BASE_URL` | 是 | — | 网关公开 URL，用于生成 MCP OAuth 回调地址。 |
| `MODEL_PROVIDER` | 是 | — | 模型提供商 ID，当前白名单为 `dmxapi`。 |
| `MODEL_ID` | 是 | — | 模型 ID，当前白名单为 `deepseek-v4.1-flash-1017`。 |
| `DMXAPI_API_KEY` | 是 | — | DMX API 密钥，由模型提供商配置读取。 |
| `HOST` | 否 | `127.0.0.1` | 监听地址。容器部署使用 `0.0.0.0`。 |
| `PORT` | 否 | `4400` | 监听端口。 |
| `DATA_DIR` | 否 | `./data` | SQLite 数据库、Session 数据和用户 Workspace 的根目录。 |
| `ATTACHMENT_MAX_MB` | 否 | `5` | 单个附件大小上限，最大 20 MB。 |
| `ATTACHMENT_MAX_COUNT` | 否 | `4` | 每条消息的附件数量上限，最大 20 个。 |
| `OAUTH_PAGE_BRAND` | 否 | SDK 默认品牌 | MCP OAuth 结果页显示的品牌名称。 |

身份验证接口应接受 `Cookie: Admin-Token=<token>`，并在验证成功时返回类似以下 JSON：

```json
{
  "code": 200,
  "data": {
    "user": {
      "userId": "user-123"
    }
  }
}
```

`userId` 仅允许字母、数字、下划线和连字符，长度为 1–64 个字符。

## 本地开发

```sh
corepack enable
pnpm install
```

在终端设置必需配置后启动网关：

```sh
# 示例值请替换为实际配置
$env:BACKEND_ME_URL = "https://your-backend.example.com/me"
$env:PUBLIC_BASE_URL = "https://your-agent.example.com"
$env:MODEL_PROVIDER = "dmxapi"
$env:MODEL_ID = "deepseek-v4.1-flash-1017"
$env:DMXAPI_API_KEY = "your-api-key"
pnpm dev
```

服务启动后默认监听 `http://127.0.0.1:4400`。健康检查：

```sh
curl http://127.0.0.1:4400/health
```

返回 `{"status":"ok"}` 表示服务已启动。需要联调 Playground 时，在另一个终端运行：

```sh
$env:GATEWAY_URL = "http://127.0.0.1:4400"
pnpm playground
```

`pnpm quickstart` 可启动网关和 Playground，并使用内置的本地身份验证模拟服务（`dev-user`）；它仍需要设置 `DMXAPI_API_KEY`。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 使用 tsx 启动网关 |
| `pnpm start` | 启动网关 |
| `pnpm playground` | 启动 Playground 开发服务器 |
| `pnpm quickstart` | 启动本地联调环境 |
| `pnpm typecheck` | TypeScript 类型检查 |
| `pnpm test` | 运行 Vitest 测试 |
| `pnpm register-mcp <servers.json>` | 从 JSON 文件登记全局 MCP Server |
| `pnpm gates` | 运行项目 Spike gates |

## HTTP API 概览

除健康检查和 OAuth 浏览器回调外，API 使用 `admin-token` Cookie 进行身份验证。用户相关资源按身份验证接口返回的 `userId` 隔离。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/health` | 健康检查 |
| `POST` | `/workspace` | 初始化当前用户的 Workspace |
| `GET` / `POST` | `/mcp` | 列出或添加个人 MCP Server |
| `DELETE` / `PATCH` | `/mcp/:name` | 移除个人 MCP Server，或启用/停用它 |
| `POST` / `GET` | `/mcp/:name/authorize...` | 发起并查询 OAuth 授权 |
| `POST` | `/admin/mcp` | 添加全局 MCP Server |
| `DELETE` | `/admin/mcp/:name` | 移除全局 MCP Server |
| `GET` / `POST` | `/sessions` | 列出 Session，或创建 Session |
| `GET` | `/sessions/events` | 订阅 Session SSE 事件 |
| `GET` / `POST` | `/sessions/:id/messages` | 查询消息历史，或发送消息并接收 SSE |
| `POST` | `/sessions/:id/forms/:formId/reply` | 回复待答 Form |
| `POST` | `/sessions/:id/forms/:formId/cancel` | 取消待答 Form |
| `POST` | `/sessions/:id/interrupt` | 中断正在运行的 Session |
| `DELETE` | `/sessions/:id` | 删除 Session |

管理员 MCP 接口的管理员身份授权由调用方负责；网关只执行与用户身份相关的验证。

## 数据与部署

默认数据保存在 `./data`，包括 MCP 配置数据库、Session 数据和用户 Workspace。生产环境应将 `DATA_DIR` 挂载到持久化存储，并妥善保管 API Key 和身份验证 Cookie。

Docker Compose 部署会监听容器内的 `4400` 端口，并将数据保存到 `bv-data` 卷。启动前需在项目根目录提供包含必需环境变量的 `.env` 文件：

```sh
docker compose up -d --build
```

## 项目结构

- `src/`：网关、HTTP API、Host、Session、Workspace、MCP 和附件逻辑及测试
- `playground/`：用于本地联调的 React Playground
- `skills/`：部署时同步到用户 Workspace 的全局 Skill
- `scripts/`：本地启动、MCP 登记和项目 gates 脚本
- `docs/`：设计记录和研究文档
- `CONTEXT.md`：领域术语和项目概念约定
