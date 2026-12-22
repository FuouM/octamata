// The GPU art of Teto's face cards (`TETO_FACE.cards` of `face.ts`): fragment shaders for `CardGpu.frag` of
// `@pve/engine/figure/face` (linear colours of a final picture, made for `sheetMat`: ink 0.0035 -> 0, paper 0.89 -> 1).
// The head, its features and their cel shaders are the engine's (`figure/head`, `figure/face`).

/** The plaster: a rounded red pill with an ink border, two pad seams and a highlight tick (`vert: 'morph'`). */
export const PLASTER_FRAG = `
      varying vec3 vN;
      varying vec2 vUv;
      void main() {
        // Rounded pill/stadium bandage SDF in normalized [-1, 1] x [-1, 1] space
        vec2 p = vec2((vUv.x * 2.0 - 1.0) * 2.7, vUv.y * 2.0 - 1.0);
        vec2 b = vec2(1.9, 0.25);
        float d = length(max(abs(p) - b, 0.0)) - 0.65;
        if (d > 0.0) discard;

        vec3 ink   = vec3(0.0035);
        vec3 red   = vec3(0.82, 0.024, 0.052);
        vec3 pad   = vec3(0.72, 0.020, 0.044);
        vec3 paper = vec3(0.89, 0.88, 0.86);

        // Crisp thin ink border around the rounded pill
        if (d > -0.14) { gl_FragColor = vec4(ink, 1.0); return; }
        // Center gauze pad seams
        if (abs(vUv.x - 0.34) < 0.020 || abs(vUv.x - 0.66) < 0.020) {
          gl_FragColor = vec4(ink, 1.0);
          return;
        }
        // Subtle white highlight tick in center pad
        if (vUv.x > 0.42 && vUv.x < 0.58 && abs(vUv.y - 0.38) < 0.065) {
          gl_FragColor = vec4(paper, 1.0);
          return;
        }
        gl_FragColor = vec4(abs(vUv.x - 0.5) < 0.16 ? pad : red, 1.0);
      }
    `;

/** The green smiley sticker held on by two strips of tape (`vert: 'uv'`). */
export const STICKER_FRAG = `
      varying vec2 vUv;
      void main() {
        // Local coords in [-29, 29] x [-17, 17] (+y down)
        float x = (vUv.x * 2.0 - 1.0) * 29.0;
        float y = (vUv.y * 2.0 - 1.0) * 17.0;
        vec3 ink   = vec3(0.0035);
        vec3 green = vec3(0.16, 0.62, 0.30);
        vec3 tape  = vec3(0.68, 0.67, 0.65);

        float r = length(vec2(x, y));
        // Circular surgical-green smiley sticker (radius 15)
        if (r < 15.6) {
          if (r > 13.4) { gl_FragColor = vec4(ink, 1.0); return; }
          // Two ink eyes
          if (abs(abs(x) - 5.0) < 1.7 && y > -7.0 && y < -1.5) { gl_FragColor = vec4(ink, 1.0); return; }
          // Smiley mouth arc
          float my = 2.0 + 5.5 * (1.0 - pow(clamp(x / 9.2, -1.0, 1.0), 2.0));
          if (abs(x) < 9.2 && abs(y - my) < 1.3) { gl_FragColor = vec4(ink, 1.0); return; }
          gl_FragColor = vec4(green, 1.0);
          return;
        }
        // Two holding tape strips
        bool t1 = x > -27.0 && x < -12.0 && y > -9.0 && y < -1.0;
        bool t2 = x > 12.0 && x < 27.0 && y > 1.0 && y < 9.0;
        if (t1 || t2) {
          bool edge = (t1 && (x < -25.8 || x > -13.2 || y < -7.8 || y > -2.2))
                   || (t2 && (x < 13.2 || x > 25.8 || y < 2.2 || y > 7.8));
          gl_FragColor = vec4(edge ? ink : tape, 1.0);
          return;
        }
        discard;
      }
    `;

/** The PATIENT blindfold: a black band with white hairlines at its top and bottom (`vert: 'uv'`). */
export const BAND_FRAG = `
      varying vec2 vUv;
      void main() {
        vec3 ink   = vec3(0.0035);
        vec3 paper = vec3(0.89, 0.88, 0.86);
        // Clean clinical black band with crisp white top/bottom hairline accents
        if (abs(vUv.y - 0.14) < 0.035 || abs(vUv.y - 0.86) < 0.035) {
          gl_FragColor = vec4(paper, 1.0);
          return;
        }
        gl_FragColor = vec4(ink, 1.0);
      }
    `;

/** The sweat drop (`vert: 'normal'`): a grey body (paper on her paper skin would vanish), an ink rim where it turns
 *  away, and a paper glint where it faces the light at the top left. */
export const SWEAT_FRAG = `
      varying vec3 vN;
      void main() {
        vec3 n = gl_FrontFacing ? normalize(vN) : -normalize(vN);
        float rim = 1.0 - abs(n.z);
        vec3 paper = vec3(0.89, 0.885, 0.875);
        vec3 grey  = vec3(0.62, 0.62, 0.615);
        vec3 ink   = vec3(0.0035);
        float glint = dot(n, normalize(vec3(-0.55, 0.6, 0.58)));
        gl_FragColor = vec4(rim > 0.42 ? ink : glint > 0.93 ? paper : grey, 1.0);
      }
    `;
