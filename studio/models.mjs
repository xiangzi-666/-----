/**
 * 模型池与角色绑定模块外观（P3-4 模块化拆分）：
 * 保持原有导出签名完全不变，内部按职责拆分至 studio/models/{shared,doubao,bindings,probe,router}.mjs。
 */
export {
  endpointFor,
  classifyFailure,
  classifyConnectionError,
  recordUsage,
} from './models/shared.mjs';

export {
  isDoubaoProvider,
  findDoubaoProvider,
} from './models/doubao.mjs';

export {
  getBinding,
  resolveModelDetailed,
  resolveModel,
  resolveAgentConfig,
  freezeModelSnapshot,
} from './models/bindings.mjs';

export {
  mergeMcpProbeItems,
  fetchModelCatalog,
} from './models/probe.mjs';

export {
  modelApi,
} from './models/router.mjs';
