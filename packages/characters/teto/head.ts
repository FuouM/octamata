// Teto's 3D cel-shaded head (`teto_misprint_spritesheet.jpg`) in head space H (+y down, +z front, +x her left):
//   head  her sculpted head and ears (`addHead` of `@pve/engine/figure/head` with `TETO_HEAD` of `face.ts`): the
//         spherical face normals, the profile morph, the nose left out of the ink hull in a front view, her skin.
//   face  her eyes, mouth, blush and cards on the head's surface (`addFace` of `@pve/engine/figure/face` with
//         `TETO_FACE`): the plaster, the blindfold (`eyes: 'band'`), the taped sticker (`mouth: 'taped'`), sweat.
//   hair  her hair part (`TETO_HAIR` of `hair.ts` on `@pve/engine/figure/hair`): the crown and back shell with
//         pointed V tips, the layered bang tufts (and the plain fringe of `TETO_HAIR_PLAIN`), the cheek locks and the
//         bevelled cross clip, as meshes of the head.
// `poseHead` sets a pose: the face of `solveFace` (the one solve that her Canvas2D face draws too) and the hair variant.
import * as THREE from 'three';
import { addHead, inkHull, sculptSurface } from '@pve/engine/figure/head';
import { addFace, poseFace, solveFace, type FaceGL } from '@pve/engine/figure/face';
import { hairClipGeo, hairClipMat, hairMat, hairShellGeo, hairTuftsGeo } from '@pve/engine/figure/hair';
import type { TetoPose } from './character';
import { TETO_HAIR, TETO_HAIR_PLAIN } from './hair';
import { TETO_FACE, TETO_HEAD } from './face';

interface HeadHandles {
  face: FaceGL;
  bangsNormal: THREE.Mesh;
  bangsPlain: THREE.Mesh;
  crossClip: THREE.Mesh;
}

export interface HeadOpts {
  /** The ink hull width (0: none; her GPU painter sets its own on each draw). */
  outlineWidth?: number;
}

/**
 * Build Teto's 3D head in head space H. Call `poseHead(root, pose)` each frame to set the expression, the gaze, the
 * mouth and the variants in place (the geometries are made once, shared by every head).
 */
export function makeHead(pose: TetoPose = {}, opts: HeadOpts = {}): THREE.Group {
  const root = new THREE.Group();
  root.name = 'tetoHead3D';
  const ow = opts.outlineWidth ?? 0, ink = TETO_HEAD.gpu.skin.ink;
  const head = addHead(TETO_HEAD, root, ow, TETO_FACE.gpu.skin);
  const face = addFace(TETO_FACE, root, sculptSurface(TETO_HEAD.gpu), TETO_HEAD.gpu.morph, head.skin);

  // her hair (`TETO_HAIR`): the crown and back shell, the bangs (and the plain fringe), the side locks, the clip
  const G = TETO_HAIR.gpu, hMat = hairMat(G.look);
  const crownMesh = new THREE.Mesh(hairShellGeo(G.shell), hMat);
  crownMesh.name = 'hairCrown';
  inkHull(crownMesh, ow * G.shell.hull, ink);
  root.add(crownMesh);

  const bangsNormal = new THREE.Mesh(hairTuftsGeo(G.bangs.tufts), hMat);
  bangsNormal.name = 'bangs';
  inkHull(bangsNormal, ow * G.bangs.hull, ink);
  root.add(bangsNormal);

  const PG = TETO_HAIR_PLAIN.gpu;
  const bangsPlain = new THREE.Mesh(hairTuftsGeo(PG.bangs.tufts), hMat);
  bangsPlain.name = 'bangsPlain';
  inkHull(bangsPlain, ow * PG.bangs.hull, ink);
  bangsPlain.visible = false;
  root.add(bangsPlain);

  // the side locks take a material of their own (the same shader): `pve rig --debug` tints them apart (`lock`)
  const sideLocks = new THREE.Mesh(hairTuftsGeo(G.locks!.tufts), hairMat(G.look));
  sideLocks.name = 'sideLocks';
  inkHull(sideLocks, ow * G.locks!.hull, ink);
  root.add(sideLocks);

  const clip = G.clip!;
  const crossClip = new THREE.Mesh(hairClipGeo(clip), hairClipMat(clip.look));
  crossClip.name = 'crossClip';
  inkHull(crossClip, ow * clip.hull, ink);
  root.add(crossClip);

  root.userData.headHandles = { face, bangsNormal, bangsPlain, crossClip } satisfies HeadHandles;
  poseHead(root, pose);
  return root;
}

/** Set a pose on a head of `makeHead` in place (no geometry is made): her face, her hair variant. */
export function poseHead(root: THREE.Group, p: TetoPose): void {
  const h = root.userData.headHandles as HeadHandles | undefined;
  if (!h) return;
  poseFace(h.face, solveFace(p, TETO_FACE.mouths));
  // her hair or its plain variant (`TETO_HAIR.plain`): its bangs, and its clip if it has one
  const hair = p.plain ? TETO_HAIR_PLAIN : TETO_HAIR;
  h.bangsNormal.visible = hair.gpu.bangs === TETO_HAIR.gpu.bangs;
  h.bangsPlain.visible = !h.bangsNormal.visible;
  h.crossClip.visible = !!hair.gpu.clip;
}
