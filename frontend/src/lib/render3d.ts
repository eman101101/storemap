/**
 * The 3D map's renderer, in parts. This module is its public surface — what
 * the map components import; the parts import one another directly.
 *
 *   camera3d.ts         the orbit camera: fitting, projection, picking rays,
 *                       and the camera pad's steps
 *   sceneBuild.ts       how tall each element stands; the floor's faces, a fixture's faces
 *   faces.ts            the quads — shelves, boxes, the route ribbon, stocking
 *   pickFixture.ts      which fixture a tap hits
 *   threeScene.ts       the WebGL raster (loaded when a 3D map first opens)
 *   overlay.ts          the screen-space pass over it
 *   labels.ts           names laid along the floor
 *   mapColors.ts        the palette and the scene theme
 */
export {
  type Camera3D, DIST_MIN, DIST_MAX, distMaxFor, fitCamera,
  screenToWorldFloor, pinchCameraDistance, cameraStep,
} from './camera3d';
export { groundFaces, fixtureParts } from './sceneBuild';
export { type Face, type StockItem, routeFaces, stockFaces } from './faces';
export { pickFixture } from './pickFixture';
export { drawOverlay, type Pin3D, type PinHit, type AisleHit, type FloatingIcons } from './overlay';
export { scaleColor, MODERN_THEME, DARK_THEME, type MapTheme } from './mapColors';
