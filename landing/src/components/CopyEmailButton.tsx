import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@virtueinitiative/shared-web';

type CopyEmailButtonProps = {
  email: string;
  variant?: 'primary' | 'outline';
};

// A mailto: link does nothing in a browser with no email app, so the help
// pages offer to copy the address instead (LAND-013).
export function CopyEmailButton({ email, variant = 'outline' }: CopyEmailButtonProps) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(email);
      setState('copied');
      timer.current = setTimeout(() => setState('idle'), 3000);
    } catch {
      setState('failed');
    }
  }

  const label =
    state === 'copied'
      ? 'Copied.'
      : state === 'failed'
        ? `Couldn't copy. The address is ${email}.`
        : 'Copy email address';

  return (
    <Button type="button" variant={variant} onClick={copy}>
      <span aria-live="polite">{label}</span>
    </Button>
  );
}
