// Design system reference: every reusable piece, with its function name.
// Entirely static, makes no API calls. The full rules are in ui/README.md.

import { html, mount, cx } from './html.mjs';
import {
  Avatar,
  Button,
  Field,
  IconButton,
  PageHeader,
  Pill,
  Segmented,
  Switch,
} from './components.mjs';
import { CheckRow, CheckSummary, StatusPill } from './app-components.mjs';

const Swatch = (name, cls) => html`<div class="flex items-center gap-2.5">
  <span class="${cx('w-9 h-9 rounded-tile border border-line-card shrink-0', cls)}"></span>
  <code class="font-mono text-sm text-ink-2">${name}</code>
</div>`;

const Section = (title, note, body) => html`<section class="spatial-card rounded-card p-4">
  <h2 class="text-heading font-semibold text-ink">${title}</h2>
  <p class="text-sm text-ink-2 mt-1 mb-4">${note}</p>
  ${body}
</section>`;

export function renderGallery(target = '#view-gallery') {
  mount(
    target,
    html`
      ${PageHeader({
        title: 'Design system',
        description: 'Every reusable piece, with its function name. The full rules are in ui/README.md',
      })}

      <div class="space-y-4">
        ${Section(
          'Buttons — 5 levels',
          "Button({ variant }). Only one primary per screen area. start/stop have their own symbol, do not pass an icon.",
          html`<div class="flex flex-wrap items-center gap-3">
            ${Button({ label: 'New profile', variant: 'primary', icon: 'plus' })}
            ${Button({ label: 'Start', variant: 'start', minWidth: 'min-w-[94px]' })}
            ${Button({ label: 'Stop', variant: 'stop', minWidth: 'min-w-[92px]' })}
            ${Button({ label: 'Check network', icon: 'radar' })} ${Button({ label: 'Ghost', variant: 'ghost' })}
            ${Button({ label: 'Starting…', loading: true })} ${Button({ label: 'Disabled', disabled: true })}
            ${IconButton({ icon: 'more-horizontal', label: 'More' })}
          </div>`,
        )}
        ${Section(
          'Height — 4 steps',
          'h-ctl-lg 34px (header, CTA, form input) · h-ctl-md 32px (buttons on cards, nav) · h-ctl-sm 28px (secondary buttons in a row) · h-ctl-xs 24px (buttons inside a field).',
          html`<div class="flex flex-wrap items-end gap-3">
            ${['lg', 'md', 'sm', 'xs'].map((s) => Button({ label: `ctl-${s}`, size: s }))}
          </div>`,
        )}
        ${Section(
          'Status — 4 tones',
          'The Pill({ tone }) and Avatar({ tone }) of the same object always share a tone. toneOf(status) takes care of that.',
          html`<div class="flex flex-wrap items-center gap-3">
            ${['running', 'starting', 'error', 'stopped'].map(StatusPill)} ${Pill({ label: 'Frozen', tone: 'warn' })}
            ${['running', 'error', 'warn', 'neutral'].map((t) =>
              Avatar({ initials: t.slice(0, 2).toUpperCase(), tone: t }),
            )}
          </div>`,
        )}
        ${Section(
          'Surfaces — 4 layers',
          'Environment (page background) → spatial-window → spatial-card / spatial-sidebar → spatial-drawer / spatial-ornament. spatial-recessed is the recessed layer for everything that takes input.',
          html`<div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm text-ink-2">
            <div class="spatial-card rounded-tile p-4 text-center">spatial-card</div>
            <div class="spatial-recessed rounded-tile p-4 text-center">spatial-recessed</div>
            <div class="spatial-drawer rounded-tile p-4 text-center">spatial-drawer</div>
            <div class="spatial-ornament rounded-tile p-4 text-center">spatial-ornament</div>
          </div>`,
        )}
        ${Section(
          'Colour',
          'Use the utilities generated from the tokens (bg-accent, text-ink-2, border-line). Never write colour codes straight into markup.',
          html`<div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            ${Swatch('bg-accent', 'bg-accent')} ${Swatch('bg-accent-soft', 'bg-accent-soft')}
            ${Swatch('bg-danger', 'bg-danger')} ${Swatch('bg-danger-soft', 'bg-danger-soft')}
            ${Swatch('bg-warn-soft', 'bg-warn-soft')} ${Swatch('bg-card', 'bg-card')}
            ${Swatch('bg-recessed', 'bg-recessed')} ${Swatch('bg-ornament', 'bg-ornament')}
          </div>`,
        )}
        ${Section(
          'Type — 7 steps',
          'text-display / title / heading / body / sm / xs / micro. Figures always get the tabular-nums class.',
          html`<div class="space-y-1.5">
            <div class="text-display font-semibold text-ink">Display 21 — view title</div>
            <div class="text-title font-semibold text-ink">Title 17 — modal title</div>
            <div class="text-heading font-semibold text-ink">Heading 14.5 — card name</div>
            <div class="text-body text-ink-2">Body 13 — regular text</div>
            <div class="text-sm text-ink-2">Small 12 — secondary description</div>
            <div class="text-xs text-ink-3">XS 11.5 — column label</div>
            <div class="text-micro font-mono text-ink-3">Micro 11 — port number</div>
          </div>`,
        )}
        ${Section(
          'Form',
          'Field, Switch, Segmented. The error shows right under the field and the field border turns danger.',
          html`<div class="space-y-3.5 max-w-md">
            ${Field({ id: 'g1', label: 'Profile name', value: 'shop-uk-03', placeholder: 'e.g. shop-uk-03' })}
            ${Field({
              id: 'g2',
              label: 'Proxy URL',
              value: 'socks5://user:pass@104.28.44.19',
              mono: true,
              error: 'Missing port — expected socks5://user:pass@host:port',
            })}
            ${Field({ id: 'g3', label: 'Host', value: '104.28.44.19', mono: true, size: 'md', hint: 'IPv4 or domain name' })}
            ${Segmented({
              ariaLabel: 'Proxy type',
              value: 'SOCKS5',
              equal: true,
              options: [
                { key: 'SOCKS5', label: 'SOCKS5' },
                { key: 'HTTP', label: 'HTTP' },
              ],
            })}
            <div class="border-t border-line pt-2 space-y-2.5">
              ${Switch({ id: 'g4', label: 'Time zone follows proxy IP', description: 'Syncs the clock with the exit IP location', checked: true })}
              ${Switch({ id: 'g5', label: 'Compress on close', description: 'Folder becomes .tar.zst, unpacked on open', checked: false })}
            </div>
          </div>`,
        )}
        ${Section(
          'Check results',
          'CheckSummary + CheckRow. pass / warn / fail, no fourth state.',
          html`<div class="space-y-2 max-w-md">
            ${CheckSummary({ passed: false, text: '1 issue in 4 checks' })}
            ${CheckRow({ label: 'Exit IP matches proxy', status: 'pass' })}
            ${CheckRow({ label: 'Time zone matches country', status: 'pass' })}
            ${CheckRow({ label: 'DNS resolved by proxy', status: 'warn' })}
            ${CheckRow({ label: 'WebRTC leaks 2405:4802:…:52c4', status: 'fail', mono: true })}
          </div>`,
        )}
        ${Section(
          'Feedback',
          'showToast(message, tone). Use it for things that are done; errors that need careful reading belong in the drawer, not a toast.',
          html`<div class="flex flex-wrap gap-3">
            ${Button({ label: 'Success toast', attrs: { 'data-action': 'demo-toast', 'data-tone': 'running' } })}
            ${Button({ label: 'Error toast', attrs: { 'data-action': 'demo-toast', 'data-tone': 'error' } })}
          </div>`,
        )}
      </div>
    `,
  );
}
