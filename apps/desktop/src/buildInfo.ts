// What build this is (VEE-084). Filled in by vite.config.ts at build time.
declare const __VEERIA_BUILD__: { version: string; build: string; revision: string; dirty: boolean; date: string };

export const BUILD_INFO = __VEERIA_BUILD__;

/** "0.1.0 (build 57, a1b2c3d4e5)" */
export const buildLabel = () =>
  `${BUILD_INFO.version} (build ${BUILD_INFO.build}, ${BUILD_INFO.revision}${BUILD_INFO.dirty ? '+changes' : ''})`;
