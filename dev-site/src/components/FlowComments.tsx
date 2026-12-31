import { useComments } from '../arch/comments';
import CommentsView from './Comments';

/** The comments on one flow of data. */
export default function FlowComments({ id, name }: { id: string; name: string }) {
  const comments = useComments();
  return <CommentsView at={`data/${id}`} name={name} comments={comments} onClearLine={() => {}} />;
}
