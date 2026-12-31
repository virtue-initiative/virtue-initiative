import type { APIRoute } from 'astro';
import { blocksOf, codeNodes } from '../../../arch/source';
import type { Node } from '../../../arch/types';

export const getStaticPaths = () =>
  codeNodes.map(({ path, node }) => ({ params: { path }, props: { node } }));

export const GET: APIRoute<{ node: Node }> = async ({ params, props }) =>
  new Response(JSON.stringify(await blocksOf(params.path!, props.node)));
