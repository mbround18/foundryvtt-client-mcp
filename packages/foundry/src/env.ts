/**
 * The globals Foundry puts on `window`. There are no official types for v14, so they stay `any` here and
 * nowhere outside this package. Passed in rather than read globally so tests can supply a fake game.
 */
export type FoundryEnv = {
  game: any;
  foundry: any;
  CONFIG: any;
  CONST: any;
  canvas: any;
  Hooks: any;
  /** Set by the Universal Battlemap Importer module. */
  DDImporter?: any;
};
