// LAND-015: the gate for the pages being built. Vite's mode is `production` for the prod site
// and `staging` for `astro build --mode staging`, as download.astro also relies on.
import releaseData from '../data/releases.json';
import { gateFor, isVisible, stableTag } from './release-gate';

export const gate = gateFor(import.meta.env.MODE, stableTag(releaseData));

export const visible = (release: string | undefined) => isVisible(release, gate);
