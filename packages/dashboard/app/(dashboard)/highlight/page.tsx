import { ActionForm } from '@/components/ActionForm';
import { AutoRefresh } from '@/components/AutoRefresh';
import {
  clearQuestionsAction,
  hideHighlightAction,
  highlightMessageAction,
  nextQuestionAction,
  removeQuestionAction,
  setHighlightCommandAction,
  setQuestionsOpenAction,
  showQuestionAction,
} from '@/lib/chat-feature-actions';
import { core } from '@/lib/core';
import { overlaysApi } from '@/lib/overlays';

interface Message {
  id: number;
  platform: string;
  displayName: string;
  content: string;
}

interface Question extends Message {
  status: string;
}

interface Shown {
  kind: string;
  displayName: string;
  content: string;
}

export default async function HighlightPage() {
  let messages: Message[] = [];
  let questions: Question[] = [];
  let shown: Shown | null = null;
  let open = false;
  let command = 'absent';
  let error: string | null = null;

  try {
    const [recent, highlight, list, settings, chat] = await Promise.all([
      core.get<{ messages: Message[] }>('/chat/recent'),
      core.get<{ highlight: Shown | null }>('/highlight'),
      core.get<{ questions: Question[] }>('/questions'),
      overlaysApi.get<{ overlay: string; values: Record<string, unknown> }[]>('/overlays/settings'),
      core.get<{ commands: { highlight: string } }>('/chat-features/commands'),
    ]);
    command = chat.commands.highlight;
    messages = recent.messages;
    shown = highlight.highlight;
    questions = list.questions;
    open = settings.find((s) => s.overlay === 'highlight')?.values.questionsOpen === true;
  } catch (err) {
    error = err instanceof Error ? err.message : 'core unreachable';
  }

  return (
    <>
      <AutoRefresh seconds={3} />
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Highlight &amp; Q&amp;A</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Show one chat message large on screen: click it below, or a mod types{' '}
          <code>!highlight &lt;viewer&gt;</code>. On Twitch a mod can also reply to the message with{' '}
          <code>!highlight</code>. <code>!highlight off</code> hides it. Add{' '}
          <code>/overlays/highlight</code> as a browser source.
        </p>
        <div className="callout">
          <div>
            Deleted and timed-out messages leave the screen by themselves on Twitch and YouTube.
            TikTok tells Croft nothing about moderation and Kick only bans and timeouts: use{' '}
            <b>Hide</b> or <b>Remove</b> here.
          </div>
        </div>

        {error ? (
          <div className="callout danger">
            <div>
              <b>Could not load.</b> {error}
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Chat command</h2>
            <span className="pill">{command === 'on' ? 'on' : 'off'}</span>
          </div>
          <div className="form-card">
            {command === 'absent' ? (
              <p className="hint">
                You have your own <code>!highlight</code> command, or removed Croft&apos;s. To use
                one for this, give it the step <code>highlight.show</code>.
              </p>
            ) : (
              <ActionForm action={setHighlightCommandAction.bind(null, command !== 'on')}>
                <button type="submit" className="btn primary">
                  {command === 'on' ? 'Turn off !highlight' : 'Turn on !highlight'}
                </button>
              </ActionForm>
            )}
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>On screen</h2>
          </div>
          <div className="form-card">
            {shown ? (
              <p>
                <b>{shown.displayName}:</b> {shown.content}
              </p>
            ) : (
              <p className="empty-note">Nothing is being shown.</p>
            )}
            <ActionForm action={hideHighlightAction}>
              <button type="submit" className="btn secondary" disabled={!shown}>
                Hide
              </button>
            </ActionForm>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Questions</h2>
            <span className="pill">{open ? 'open' : 'closed'}</span>
          </div>
          <div className="form-card" style={{ maxWidth: 'none' }}>
            <p className="hint">
              While open, viewers add questions with <code>!ask your question</code>. Opening
              Q&amp;A switches that command on.
            </p>
            <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
              <ActionForm action={setQuestionsOpenAction.bind(null, !open)}>
                <button type="submit" className="btn primary">
                  {open ? 'Close Q&A' : 'Open Q&A'}
                </button>
              </ActionForm>
              <ActionForm action={nextQuestionAction}>
                <button type="submit" className="btn secondary" disabled={questions.length === 0}>
                  Show next
                </button>
              </ActionForm>
              <ActionForm action={clearQuestionsAction}>
                <button type="submit" className="btn secondary">
                  Clear list
                </button>
              </ActionForm>
            </div>
            <div className="table-wrap">
              <table>
                <tbody>
                  {questions.map((q) => (
                    <tr key={q.id}>
                      <td>
                        <b>{q.displayName}</b> {q.status === 'showing' ? '(on screen)' : ''}
                        {q.status === 'blocked' ? '(blocked by automod, not shown)' : ''}
                      </td>
                      <td style={{ overflowWrap: 'anywhere' }}>{q.content}</td>
                      <td>
                        <ActionForm action={showQuestionAction.bind(null, q.id)}>
                          <button type="submit" className="btn secondary">
                            Show
                          </button>
                        </ActionForm>
                      </td>
                      <td>
                        <ActionForm action={removeQuestionAction.bind(null, q.id)}>
                          <button type="submit" className="btn secondary">
                            Remove
                          </button>
                        </ActionForm>
                      </td>
                    </tr>
                  ))}
                  {questions.length === 0 ? (
                    <tr>
                      <td className="empty-note">No questions waiting.</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Recent chat</h2>
          </div>
          <div className="form-card" style={{ maxWidth: 'none' }}>
            <div className="table-wrap">
              <table>
                <tbody>
                  {messages.map((m) => (
                    <tr key={m.id}>
                      <td className="mono">{m.platform}</td>
                      <td>
                        <b>{m.displayName}</b>
                      </td>
                      <td style={{ overflowWrap: 'anywhere' }}>{m.content}</td>
                      <td>
                        <ActionForm action={highlightMessageAction.bind(null, m.id)}>
                          <button type="submit" className="btn secondary">
                            Highlight
                          </button>
                        </ActionForm>
                      </td>
                    </tr>
                  ))}
                  {messages.length === 0 ? (
                    <tr>
                      <td className="empty-note">No chat in the last two hours.</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
