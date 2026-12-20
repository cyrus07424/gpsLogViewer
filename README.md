This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Google Maps layer

To enable the Google satellite layer in the map control, set `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` in `.env.local` for local development.

For GitHub Actions / GitHub Pages builds, add the same value as the repository secret `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` so the production build can include the Google layer.

## GSI Vector map

The map control also includes a **地理院地図Vector** base layer. It draws the experimental
GSI vector tiles without a raster underlay, so no extra API key is required. Labels are
rendered separately and remain horizontal when the map rotates: screen-aligned DOM
markers in Leaflet, and viewport-aligned text symbols in MapLibre. Standard/Pale raster
basemaps still rotate their embedded labels with the map.

## MachGL (Geolonia) layer

The map engine switch also offers **MachGL**, Geolonia's WebGL map library
([release announcement](https://www.geolonia.com/news/2026-11-16-machgl-release/)).
MachGL is loaded from Geolonia's CDN at runtime; it is not bundled. Its basemaps are
the Geolonia styles `geolonia/basic-v2` and `geolonia/gsi`, plus `geolonia/toranomon`,
which renders PLATEAU 3D buildings pitched at 67°.

The loader follows the [official documentation](https://geolonia.github.io/machgl/ja/getting-started.html):
it loads the script-tag (UMD) build from the version-pinned URL
`https://cdn.geolonia.com/machgl/v0.1.1/machgl.umd.js` (`MACHGL_SCRIPT_BASE` in
`app/lib/machgl.ts`) with a plain `<script>` tag and no Subresource Integrity hash.
Files under the version URL never change, unlike the mutable `main` channel — an SRI
pin against `main` broke the loader every time Geolonia shipped an update (twice in
December 2026). To upgrade MachGL, review the new version and bump the version in the URL.

Geolonia-hosted styles require a Geolonia API key. Set `NEXT_PUBLIC_GEOLONIA_API_KEY`
in `.env.local` for local development, or as the repository secret
`NEXT_PUBLIC_GEOLONIA_API_KEY` for GitHub Actions / GitHub Pages builds. Without a key
the MachGL view shows a notice and the hosted styles cannot load; Leaflet and MapLibre
do not need a key and keep working.

## Map engines

Use the **Leaflet / MapLibre / MachGL** buttons at the top right to switch rendering engines.
Leaflet remains the default. Switching preserves the loaded GPS log, playback position,
speed coloring, marker type, follow mode, and heading-up setting; the new map fits the
loaded track. MapLibre requires WebGL and provides GSI Standard, Pale, aerial imagery,
Blank, Vector, and OpenStreetMap basemaps without an API key. Google satellite remains
available only in Leaflet. MapLibre support is based on the `feature/maplibre` implementation.

Run `npm test` (Node.js 22.6 or later) for shared map-data and bearing regression tests.
