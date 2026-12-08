import { Logger } from './logger.mjs';

/** @typedef {(payload?: unknown) => void} TopicListener */

/**
 * Lightweight topic pub/sub channel decoupling producers from subscribers.
 */
export class EventBus {
  constructor() {
    /** @type {Record<string, TopicListener[]>} */
    this.listeners = {};
  }

  /**
   * @param {string} topic
   * @param {TopicListener} fn
   * @returns {() => void}
   */
  on(topic, fn) {
    (this.listeners[topic] || (this.listeners[topic] = [])).push(fn);
    return () => this.off(topic, fn);
  }

  /**
   * @param {string} topic
   * @param {TopicListener} fn
   */
  off(topic, fn) {
    if (!this.listeners[topic]) return;
    this.listeners[topic] = this.listeners[topic].filter((f) => f !== fn);
  }

  /**
   * @param {string} topic
   * @param {unknown} [payload]
   */
  emit(topic, payload) {
    (this.listeners[topic] || []).forEach((fn) => {
      try {
        fn(payload);
      } catch (e) {
        Logger.error('eventBus', `subscriber to "${topic}" threw:`, e);
      }
    });
  }
}

export const eventBus = new EventBus();
