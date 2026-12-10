# 审片组建接入说明（给 AI-3 工作台）

本目录是独立审片组件，**不修改也不覆盖** `studio/public/app.js`、`index.html`、`style.css`。

## 独立页面

启动 Studio 后直接访问：

```
http://127.0.0.1:8787/review/
http://127.0.0.1:8787/review/?job=<jobId>
http://127.0.0.1:8787/review/?project=<projectId>
```

页面复用 `/style.css` 的基础 token，并加载自己的 `review.css`。

## 嵌入工作台（最小改动）

在工作台详情页放一个容器，然后：

```js
import { mountReviewDesk } from './review/mount.js';

const review = mountReviewDesk(document.querySelector('#review-slot'), {
  jobId: currentJobId,
  projectId: currentProjectId,
});
```

组件用 iframe 隔离，不会与工作台的全局状态、事件委托、样式互相污染。

如果 AI-3 要把审片做成工作台内部页面而不是 iframe，可直接复用以下接口：

- `GET /api/review/queue`
- `GET /api/review/jobs/:jobId`
- `POST /api/review/jobs/:jobId/annotations`
- `POST /api/review/jobs/:jobId/annotations/:annotationId/resolve`
- `POST /api/review/jobs/:jobId/decision`
- `POST /api/review/jobs/:jobId/rework`
- `POST /api/review/jobs/:jobId/export`
- `GET /api/review/versions/:planId/compare`
- `POST /api/review/plans/:planId/produce`

写请求带 `x-studio-request: 1`。人工结论只写 Ops W5，组件不提供第二个通过入口。

## 与 AI-3 的边界

- AI-3 负责工作台整体布局、导航、任务中心；
- 本组件负责审片对象、播放器、时间轴批注、镜头意见、通过/驳回、返工子版本入口、手动导出；
- 共享后端 `server.mjs`、`projects.mjs` 的接入改动单独提交，见 `03_证据/sprint-02-review/SHARED_PATCHES.md`。
