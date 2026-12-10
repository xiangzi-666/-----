// AI-3 工作台接入点：只挂载独立审片组件，不修改 app.js 的既有页面结构。
// 用法：
//   import { mountReviewDesk } from './review/mount.js';
//   mountReviewDesk(document.querySelector('#review-slot'), { jobId, projectId });
// 组件通过同源 /api/review/* 读写；iframe 隔离样式与脚本，避免与工作台状态互相污染。
export function mountReviewDesk(container, options = {}) {
  if (!container) throw new Error('mountReviewDesk 需要容器元素');
  const params = new URLSearchParams();
  if (options.jobId) params.set('job', options.jobId);
  if (options.projectId) params.set('project', options.projectId);
  params.set('embed', '1');
  const frame = document.createElement('iframe');
  frame.src = `/review/?${params.toString()}`;
  frame.title = '审片台';
  frame.style.cssText = 'width:100%;height:calc(100vh - 140px);min-height:720px;border:0;border-radius:14px;background:#f5f6f4';
  container.replaceChildren(frame);
  return {
    frame,
    open(jobId, projectId) {
      const next = new URLSearchParams({ embed: '1' });
      if (jobId) next.set('job', jobId);
      if (projectId) next.set('project', projectId);
      frame.src = `/review/?${next.toString()}`;
    },
    destroy() { frame.remove(); },
  };
}
