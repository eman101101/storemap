/**
 * The 3D map's renderer, in parts. This module is its public surface — what
 * the map components import; the parts import one another directly.
 *
 *   camera3d.ts         the orbit camera: fitting, projection, picking rays
 *   sceneBuild.ts       how tall each element stands; a floor's static faces
 *   faces.ts            the quads — shelves, boxes, the route ribbon, stocking
 *   bsp.ts              exact back-to-front depth ordering
 *   pickFixture.ts      which fixture a tap hits
 *   classicRenderer.ts  the Canvas2D frame (the classic engine)
 *   overlay.ts          the screen-space pass both engines share
 *   labels.ts           names laid along the floor
 *   mapColors.ts        the palette and the scene theme
 */
export {
  type Camera3D, DIST_MIN, DIST_MAX, distMaxFor, fitCamera,
  screenToWorldFloor, pinchCameraDistance,
} from './camera3d';
export { buildSceneFaces, shelfDetailForDist, type ShelfDetail } from './sceneBuild';
export { type Face, type StockItem, routeFaces, stockFaces } from './faces';
export { buildSceneBSP } from './bsp';
export { pickFixture } from './pickFixture';
export { renderScene } from './classicRenderer';
export { drawOverlay, type Pin3D, type PinHit, type AisleHit } from './overlay';
export { scaleColor, MODERN_THEME, DARK_THEME, type MapTheme } from './mapColors';
