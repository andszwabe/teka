export {
  computePdq,
  computePdqDihedral,
  dihedral,
  formatAssetPdq,
  hamming,
  hexToPdq,
  minDihedralHamming,
  pdqToHex,
  type PdqResult,
} from './pdq';

export {
  fileSha256,
  hasExactIdentityMatch,
  imageDataHash,
  pixelStableHash,
  type IdentityHashOptions,
  type PixelStableHash,
} from './identity';

export {
  extractRawAnchor,
  extractWithExiftool,
  type AnchorResult,
  type AnchorUnsupportedReason,
  type ExtractAnchorOptions,
  type RawAnchorSource,
  type RawAnchorTag,
} from './anchor';

export {
  computeHomographyAreaRatio,
  computeQuadArea,
  downscaleDimensions,
  isGeometricVerifierAvailable,
  verifyGeometry,
  type RawImageInput,
} from './geometric';

export {
  captureTupleCorroborates,
  matchAsset,
  type Candidate,
  type CaptureTuple,
  type CaptureTupleVerdict,
  type FingerprintSubject,
  type LinkStatus,
  type MatchAssetOptions,
  type MatchConfidence,
  type MatchMethod,
  type MatchResult,
  type Verification,
} from './matcher';

export {
  ProvenanceService,
  type ProvenanceServiceOptions,
  type ProvenanceStats,
} from './provenance-service';
