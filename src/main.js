/**
 * Formatron Application Bootstrap.
 */

import { FormatronApp } from './ui/appController.js';

const app = new FormatronApp();

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => app.init());
} else {
  app.init();
}
