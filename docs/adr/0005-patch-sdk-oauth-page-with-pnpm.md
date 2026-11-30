# 用 pnpm 补丁让 SDK 的授权结果页换品牌名

MCP 授权完成后，SDK 在网关所在机器的本地回调服务里渲染成功或失败页，页面里的 “OpenCode”（logo、标题后缀、正文、脚注）写死在 `@opencode/core` 的 `oauth/page` 里，没有任何配置入口。我们用 pnpm 自带的补丁机制（`package.json` 的 `pnpm.patchedDependencies`）给 `@opencode/core@2.4.3` 打补丁：补丁只在渲染成功页、失败页时读取一个全局钩子（`Symbol.for("bv-agent.oauthPage")`，一个字符串），把固定文案里的 “OpenCode” 换成它，logo 位置换成这个名字的纯文字；没有钩子时输出与原来逐字节相同。钩子由网关的 `src/oauth-page.ts` 在启动时根据环境变量 `OAUTH_PAGE_BRAND` 设置。

只提供“品牌名”这一个配置：文案、配色、语言、自动关闭延迟等其他定制项已经评估后去掉，需要时再加。

不用 `patch-package`：pnpm 的严格布局下根 `node_modules` 里只有 `@opencode/sdk`，没有 `@opencode/core`，且 `@opencode/core@2.4.3` 有两份 peer 变体；pnpm 自带的补丁由 `pnpm install` 自己应用，并把补丁哈希记进 lockfile，不需要 postinstall。

仓库固定使用 pnpm 8.15.9（`package.json` 的 `packageManager`），`@opencode/sdk` 固定为精确版本 2.4.3，因为补丁绑定在 `@opencode/core@2.4.3` 这个精确版本上。

代价：

- 补丁针对 `@opencode/core@2.4.3` 里带哈希的 chunk 文件（`dist/chunks/space-yb20nhc3.js`），升级 SDK 后要重新生成补丁：`pnpm patch @opencode/core@<新版本> --ignore-existing`，改完 `pnpm patch-commit`。pnpm 8.15.9 遇到同一版本的两份 peer 变体会弹出交互选择，非交互环境需要用管道给它一个回车（`cmd /c "echo.| pnpm patch …"`）。`src/oauth-page.test.ts` 会在补丁失效时报错，并且里面写死的默认页面哈希也要随 SDK 重新计算。
- 补丁登记在 `package.json` 里是 pnpm 8.x 的写法；将来升级到 pnpm 10 及以上，要迁到 `pnpm-workspace.yaml`。
- 只替换成功页和失败页里的固定文案，不替换 `bootstrap` 页的文案（MCP 授权不走它）；但 `bootstrap` 页和这两页共用 `renderCard`，所以配置品牌名后它的 logo 位置也会变成品牌名文字。
- 配置是全局一份，不按用户或请求语言切换；页面其余部分仍是英文。
