// Comments on the map. They need a server, which the build names in PUBLIC_COMMENTS_URL. The
// public site has none, and offers a GitHub issue about the same place instead.
import { useEffect, useState } from 'preact/hooks';
import { REPO } from './links';

export type Message = { by: 'reader' | 'maintainer'; text: string; time: number };
/** A line of source, with its text so that it can be found again after the code moves. */
export type Line = { file: string; number: number; text: string };
export type Thread = {
  id: string;
  at: string;
  line?: Line;
  messages: Message[];
  done?: boolean;
};

export const COMMENTS_URL: string | undefined = import.meta.env.PUBLIC_COMMENTS_URL || undefined;

const REFRESH_MS = 15_000;

export type Comments = {
  threads: Thread[];
  failed: boolean;
  /** Each resolves to whether the server took it. */
  ask: (at: string, text: string, line?: Line) => Promise<boolean>;
  reply: (id: string, text: string) => Promise<boolean>;
  setDone: (id: string, done: boolean) => Promise<boolean>;
};

export function useComments(): Comments {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [failed, setFailed] = useState(false);

  async function call(path: string, body?: object): Promise<boolean> {
    try {
      const response = await fetch(
        COMMENTS_URL + path,
        body && {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      if (!response.ok) throw new Error(String(response.status));
      setThreads(await response.json());
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  }

  // Answers arrive while the page is open.
  useEffect(() => {
    if (!COMMENTS_URL) return;
    const load = () => document.visibilityState === 'visible' && void call('');
    load();
    const timer = setInterval(load, REFRESH_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);

  return {
    threads,
    failed,
    ask: (at, text, line) => call('', { at, text, line }),
    reply: (id, text) => call(`/${id}`, { text }),
    setDone: (id, done) => call(`/${id}`, { done }),
  };
}

/** A new GitHub issue that says which place on the map it is about. */
export function issueLink(name: string, url: string): string {
  const query = new URLSearchParams({
    title: `Question about ${name}`,
    body: `\n\nAbout this place on the architecture map: ${url}`,
  });
  return `${REPO}/issues/new?${query}`;
}
