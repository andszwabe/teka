/**
 * The renderer's handle on the wizard's pure rules. The functions live in `src/shared` so the test
 * runner's Node project can typecheck them alongside the core tests; the components import them
 * from here and the behaviour is identical.
 */
export * from '../../../shared/import-wizard-rules';
