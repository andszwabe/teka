/**
 * Entry point. Installs the known-benign warning filter, then loads the real main module dynamically.
 *
 * This indirection is required: the bundler turns external dependencies into `require(...)` calls at the very top of
 * the emitted file, so a static `import './main'` still puts `require('sharp')` ABOVE the filter and sharp's advisory
 * warning is printed anyway. A dynamic import is the only ordering guarantee that survives bundling.
 */
import './quiet-known-warnings';

void import('./main');
