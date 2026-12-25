declare module 'opencv-wasm' {
  export interface CvPoint2f {
    readonly x: number;
    readonly y: number;
  }

  export interface CvKeyPoint {
    readonly pt: CvPoint2f;
  }

  export interface CvKeyPointVector {
    size(): number;
    get(index: number): CvKeyPoint;
    delete(): void;
  }

  export interface CvDMatch {
    readonly queryIdx: number;
    readonly trainIdx: number;
    readonly distance: number;
  }

  export interface CvDMatchVector {
    size(): number;
    get(index: number): CvDMatch;
    delete(): void;
  }

  export interface CvDMatchVectorVector {
    size(): number;
    get(index: number): CvDMatchVector;
    delete(): void;
  }

  export interface CvMat {
    readonly rows: number;
    readonly cols: number;
    readonly data64F: Float64Array;
    empty(): boolean;
    ucharPtr(row: number, col: number): Uint8Array;
    delete(): void;
  }

  export interface CvSize {
    readonly width: number;
    readonly height: number;
  }

  export interface CvOrb {
    detectAndCompute(
      image: CvMat,
      mask: CvMat,
      keypoints: CvKeyPointVector,
      descriptors: CvMat,
    ): void;
    delete(): void;
  }

  export interface CvBFMatcher {
    knnMatch(
      queryDescriptors: CvMat,
      trainDescriptors: CvMat,
      matches: CvDMatchVectorVector,
      k: number,
    ): void;
    delete(): void;
  }

  export interface CvNamespace {
    readonly CV_8UC1: number;
    readonly CV_32FC2: number;
    readonly NORM_HAMMING: number;
    readonly RANSAC: number;
    readonly INTER_AREA: number;
    onRuntimeInitialized?: (() => void) | null;
    Mat: new () => CvMat;
    Size: new (width: number, height: number) => CvSize;
    ORB: new (nfeatures?: number) => CvOrb;
    BFMatcher: new (normType?: number, crossCheck?: boolean) => CvBFMatcher;
    KeyPointVector: new () => CvKeyPointVector;
    DMatchVectorVector: new () => CvDMatchVectorVector;
    matFromArray(
      rows: number,
      cols: number,
      type: number,
      data: ArrayLike<number>,
    ): CvMat;
    resize(
      src: CvMat,
      dst: CvMat,
      dsize: CvSize,
      fx?: number,
      fy?: number,
      interpolation?: number,
    ): void;
    findHomography(
      srcPoints: CvMat,
      dstPoints: CvMat,
      method: number,
      ransacReprojThreshold: number,
      mask: CvMat,
    ): CvMat;
  }

  export const cv: CvNamespace;
  export function cvTranslateError(cvInstance: CvNamespace, err: number): string;
}
