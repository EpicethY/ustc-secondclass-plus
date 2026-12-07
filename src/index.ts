/**
 * SecondClass+ 公共 API。
 *
 * 其他项目既可以用 HTTP 接口，也可以直接把这个包当库引入：
 *
 * ```ts
 * import { CreditService, loadConfig } from 'secondclass-plus';
 * const service = new CreditService({ config: loadConfig() });
 * const summary = await service.getSummary();
 * ```
 */
export { loadConfig, ConfigError } from './config.ts';
export type { Config, AuthConfig, TotalMode as ConfigTotalMode } from './config.ts';
export { createLogger, silentLogger } from './logger.ts';
export type { Logger, LogLevel } from './logger.ts';

export { HttpClient, HttpError } from './http/client.ts';
export { CookieJar } from './http/cookie-jar.ts';

export { SessionManager, LoginError } from './auth/index.ts';
export type { LoginMethod, Session } from './auth/index.ts';
export { loginViaCas, CasLoginError } from './auth/cas.ts';

export { YouthClient, YouthApiError, AuthExpiredError } from './youth/client.ts';
export { ENDPOINTS, API_PREFIX, STATUS_TEXT, statusText } from './youth/endpoints.ts';

export {
  MODULES,
  buildSummary,
  formatSummaryText,
  formatSummaryCompact,
  formatModuleLine,
  formatTotalLine,
  roundHours,
} from './model/credits.ts';
export type {
  CreditSummary,
  ModuleSummary,
  ModuleCode,
  PendingHourItem,
  EnrolledOpenItem,
  StudentProfile,
  TotalMode,
} from './model/credits.ts';

export { CreditService, inferAcademicYear } from './service.ts';
export { createApiServer, serve, toApiPayload, VERSION } from './api/server.ts';
