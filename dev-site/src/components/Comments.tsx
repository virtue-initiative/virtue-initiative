import { useEffect, useState } from 'preact/hooks';
import { COMMENTS_URL, issueLink, type Comments, type Line, type Thread } from '../arch/comments';

const when = (time: number) =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A text box that keeps what was typed when sending fails. */
function Write({
  label,
  button,
  onSend,
  id,
}: {
  label: string;
  button: string;
  onSend: (text: string) => Promise<boolean>;
  id: string;
}) {
  const [text, setText] = useState('');
  const [state, setState] = useState<'' | 'sending' | 'failed'>('');

  async function send() {
    if (!text.trim() || state === 'sending') return;
    setState('sending');
    const sent = await onSend(text.trim());
    if (sent) setText('');
    setState(sent ? '' : 'failed');
  }

  return (
    <form
      class="write"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <label for={id}>{label}</label>
      <textarea
        id={id}
        rows={3}
        maxLength={4000}
        value={text}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void send();
        }}
      />
      <button type="submit" disabled={!text.trim() || state === 'sending'}>
        {button}
      </button>
      {state === 'failed' && <p role="alert">It was not sent. Try again.</p>}
    </form>
  );
}

function ThreadView({ thread, comments }: { thread: Thread; comments: Comments }) {
  return (
    <li class={thread.done ? 'thread done' : 'thread'}>
      {thread.line && (
        <p class="thread-line">
          Line {thread.line.number}: <code>{thread.line.text.trim()}</code>
        </p>
      )}
      {thread.messages.map((message) => (
        <div class={`message ${message.by}`} key={message.time}>
          <p class="message-by">
            {message.by === 'maintainer' ? 'Answer' : 'Comment'} · {when(message.time)}
          </p>
          <p class="message-text">{message.text}</p>
        </div>
      ))}
      <button
        type="button"
        class="link"
        onClick={() => void comments.setDone(thread.id, !thread.done)}
      >
        {thread.done ? 'Open it again' : 'Mark as done'}
      </button>
      {!thread.done && (
        <details>
          <summary>Reply</summary>
          <Write
            id={`reply-${thread.id}`}
            label="Your reply"
            button="Reply"
            onSend={(text) => comments.reply(thread.id, text)}
          />
        </details>
      )}
    </li>
  );
}

type Props = {
  at: string;
  name: string;
  comments: Comments;
  line?: Line;
  onClearLine: () => void;
};

/** The comments on one place, at the end of the panel. */
export default function CommentsView({ at, name, comments, line, onClearLine }: Props) {
  // The address is only known in the browser.
  const [url, setUrl] = useState('');
  useEffect(() => setUrl(location.href), [at]);

  if (!COMMENTS_URL) {
    return (
      <>
        <h3>Questions</h3>
        <p>
          <a href={issueLink(name, url)}>Ask about this on GitHub.</a>
        </p>
      </>
    );
  }
  const here = comments.threads.filter((t) => t.at === at);
  const sorted = [...here].sort((a, b) => Number(!!a.done) - Number(!!b.done));
  return (
    <section class="comments" aria-label="Comments">
      <h3>Comments</h3>
      {comments.failed && <p role="alert">The comments did not load.</p>}
      <ul>
        {sorted.map((thread) => (
          <ThreadView key={thread.id} thread={thread} comments={comments} />
        ))}
      </ul>
      {line && (
        <p class="thread-line">
          About line {line.number}: <code>{line.text.trim()}</code>{' '}
          <button type="button" class="link" onClick={onClearLine}>
            Not this line
          </button>
        </p>
      )}
      <Write
        key={at}
        id="new-comment"
        label={`Ask or say something about ${name}`}
        button="Send"
        onSend={async (text) => {
          const sent = await comments.ask(at, text, line);
          if (sent) onClearLine();
          return sent;
        }}
      />
    </section>
  );
}
