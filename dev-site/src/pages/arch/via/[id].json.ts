import type { APIRoute } from 'astro';
import { allCalls, BOUNDARIES, type Boundary } from '../../../arch/boundaries';
import { blocksOf } from '../../../arch/source';

export const getStaticPaths = () =>
  BOUNDARIES.map((boundary) => ({ params: { id: boundary.id }, props: { boundary } }));

/** The source of the types that each call carries. */
export const GET: APIRoute<{ boundary: Boundary }> = async ({ props }) => {
  const calls = allCalls(props.boundary).map(async (call) => [
    call.id,
    {
      send: await blocksOf(call.id, { code: call.send }),
      reply: await blocksOf(call.id, { code: call.reply }),
    },
  ]);
  return new Response(JSON.stringify(Object.fromEntries(await Promise.all(calls))));
};
