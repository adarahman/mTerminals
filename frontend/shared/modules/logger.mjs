// Gated structured logger (ES module).
// Explicit exports without implicit global leakage.

/** @typedef {'debug' | 'info' | 'warn' | 'error' | 'silent'} LogLevel */

/** @type {Readonly<Record<LogLevel, number>>} */
export const LOG_LEVELS = Object.freeze({
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  silent: 4,
});

const defaultHost = typeof location !== 'undefined' && location && location.hostname
  ? location.hostname
  : '';

export const Logger = {
  /** @type {LogLevel} */
  level: /^(localhost|127\.0\.0\.1)$/.test(defaultHost) ? 'debug' : 'warn',

  /** @param {LogLevel} level */
  setLevel(level) {
    if (level in LOG_LEVELS) this.level = level;
  },

  /**
   * @param {LogLevel} level
   * @returns {boolean}
   */
  _enabled(level) {
    return LOG_LEVELS[level] >= LOG_LEVELS[this.level];
  },

  /**
   * @param {string} [tag]
   * @returns {string}
   */
  _fmt(tag) {
    return tag ? `[${tag}]` : '';
  },

  /**
   * @param {string} tag
   * @param {...unknown} args
   */
  debug(tag, ...args) {
    if (this._enabled('debug')) console.debug(this._fmt(tag), ...args);
  },

  /**
   * @param {string} tag
   * @param {...unknown} args
   */
  info(tag, ...args) {
    if (this._enabled('info')) console.info(this._fmt(tag), ...args);
  },

  /**
   * @param {string} tag
   * @param {...unknown} args
   */
  warn(tag, ...args) {
    if (this._enabled('warn')) console.warn(this._fmt(tag), ...args);
  },

  /**
   * @param {string} tag
   * @param {...unknown} args
   */
  error(tag, ...args) {
    if (this._enabled('error')) console.error(this._fmt(tag), ...args);
  },
};
