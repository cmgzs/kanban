# 坐了么违法犯罪通报看板 — 云同步数据仓库

本仓库是「坐了么」看板多用户数据同步的**唯一权威数据源**。所有手机 App（APK / PWA）启动时都读取本仓库的 `data.json`，因此所有用户看到的数据条数与内容完全一致。

## 仓库文件说明

| 文件 | 作用 |
|------|------|
| `data.json` | 通报数据（当前 143 条），App 读取的唯一数据源 |
| `updater.js` | 自动更新器：抓取央视网 / 人民网等权威源，合并新通报后写回 `data.json` |
| `.github/workflows/update-data.yml` | GitHub Actions 定时任务：每天北京时间 09:00、21:00 自动运行 `updater.js` 并提交更新 |

## 数据来源规则（重要）

自动更新严格遵循权威来源策略，请勿修改：

- **优先**：央视新闻系列（cctv.com / cctv.cn / cntv.cn）+ 人民网系列（people.com.cn / people.cn / peopleapp.com）
- **兜底**：政府 / 纪检监察 / 司法 / 新华网 / 光明网 / 中国新闻网等权威网站
- **拒绝**：腾讯 / 搜狐 / 新浪 / 今日头条 / 搜狗百科等商业聚合站
- **链接必须是内容页**：不采用首页 / 搜索页 / 栏目列表页 / 专题聚合页

规则已内置在 `updater.js` 的 `authorityTier()` 与 `isArticleUrl()` 函数中，自动更新时会自动执行。

## 部署步骤

### 一、GitHub 仓库（主仓库，分支 main）

1. 把本目录下所有文件（含隐藏的 `.github` 文件夹）上传到 `cmgzs/kanban` 的 `main` 分支。
   - 可直接用 Git 命令：
     ```
     git clone https://github.com/cmgzs/kanban.git
     # 把本目录文件复制进克隆的仓库根目录（包含 .github 文件夹）
     git add -A && git commit -m "初始化云同步数据" && git push
     ```
2. 确认仓库**已设为 Public（公开）**。私有仓库 App 无法匿名读取。
3. 打开仓库页面的 **Actions** 标签，确认 "每日更新通报数据" 工作流已启用。
4. 在 Actions 页面点一次 **Run workflow** 手动验证：运行成功后 `data.json` 会被更新并提交。

### 二、Gitee 仓库（备份仓库，分支 master）

Gitee 仓库用于国内加速与备份，两种方式任选其一：

**方式 A：从 GitHub 镜像同步（推荐）**
- 在 Gitee 仓库页面进入「管理 → 仓库镜像管理 → 添加镜像」，来源填 GitHub 仓库地址，设置定时同步。
- Gitee 免费版镜像同步频率有限制，作为备份足够。

**方式 B：Gitee Go 定时更新**
- 在 Gitee 仓库启用 Gitee Go，添加流水线，每天定时执行 `node updater.js` 并推送 `data.json`。
- 配置方式与 GitHub Actions 类似。

**方式 C：手动更新**
- 定期从 GitHub 仓库下载 `data.json`，上传覆盖 Gitee 仓库的同名文件。

### 三、Gitee Pages（PWA 浏览器端需要，APK 不需要）

如果希望 PWA（浏览器）也能从 Gitee 读取：
- Gitee 仓库 → 服务 → Gitee Pages → 部署（分支选 `master`）。
- APK 端走 Gitee raw 直链，不需要 Pages 也能读。

## App 端读取地址（已内置，无需手动配置）

- GitHub 直链：`https://raw.githubusercontent.com/cmgzs/kanban/main/data.json`
- GitHub CDN：`https://cdn.jsdelivr.net/gh/cmgzs/kanban@main/data.json`
- Gitee 直链：`https://gitee.com/cmgzs/kanban/raw/master/data.json`
- Gitee Pages：`https://cmgzs.gitee.io/kanban/data.json`

读取优先级：GitHub 直链 → GitHub CDN → Gitee 直链 → Gitee Pages → 本地缓存 → 内置数据。
任意一处成功即可更新；全部失败时 App 仍可用本地缓存或内置数据离线查看。

## 常见问题

**Q：用户手机上的旧增量数据会被覆盖吗？**
A：会。仓库是唯一权威源，App 读到仓库数据后以仓库为准覆盖本地。这正是"所有用户数据一致"的保证。若某条通报仅在某台手机本地存在而仓库没有，说明它未被权威源收录，同步后会不显示。

**Q：更新频率如何？**
A：GitHub Actions 每天两次（09:00、21:00 北京时间），可在 Actions 页面随时手动触发。Gitee 按你选的镜像 / 流水线 / 手动方式。

**Q：如何让新数据更快到达用户？**
A：用户打开 App 时即拉取一次；App 回到前台、每 5 分钟也会检查。手动在 Actions 触发更新后，用户下次打开即可看到。
