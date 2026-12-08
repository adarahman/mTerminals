import { LOG_LEVELS, Logger } from './logger.mjs';
import { EventBus, eventBus } from './event-bus.mjs';

/**
 * Expose core logger and eventBus onto `globalThis` once for bundle 1
 * while downstream classic scripts are incrementally migrated to ES modules.
 */
export function installCoreGlobals(target = globalThis) {
  Object.assign(target, {
    LOG_LEVELS,
    Logger,
    EventBus,
    eventBus,
  });
  return target;
}

installCoreGlobals(globalThis);
