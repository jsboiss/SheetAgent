import { useEffect, useMemo, useRef, useState } from 'react';

const gsiScriptId = 'google-identity-services';
const sheetsScope = 'https://www.googleapis.com/auth/spreadsheets';
const sheetRange = 'A1:Z500';
const writeBlockPattern = /<sheet_write>\s*([\s\S]*?)\s*<\/sheet_write>/i;

function extractSheetId(value) {
  const trimmedValue = value.trim();

  if (!trimmedValue) {
    return '';
  }

  const urlMatch = trimmedValue.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);

  if (urlMatch) {
    return urlMatch[1];
  }

  if (/^[a-zA-Z0-9-_]{20,}$/.test(trimmedValue)) {
    return trimmedValue;
  }

  return '';
}

function createBubbleId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return `bubble-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function loadGsiScript() {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) {
      resolve();
      return;
    }

    const existingScript = document.getElementById(gsiScriptId);

    if (existingScript) {
      existingScript.addEventListener('load', resolve, { once: true });
      existingScript.addEventListener('error', reject, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.id = gsiScriptId;
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

async function fetchGoogleJson(url, token) {
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message = data.error?.message || 'Google API request failed.';
    throw new Error(message);
  }

  return data;
}

async function sendGoogleJson(url, token, payload) {
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message = data.error?.message || 'Google API write failed.';
    throw new Error(message);
  }

  return data;
}

function parseSheetWrite(text) {
  const match = text.match(writeBlockPattern);

  if (!match) {
    return {
      prose: text.trim(),
      write: null,
      error: '',
    };
  }

  try {
    const write = JSON.parse(match[1]);
    const validWrite =
      write &&
      typeof write.range === 'string' &&
      Array.isArray(write.values) &&
      write.values.every((x) => Array.isArray(x));

    if (!validWrite) {
      throw new Error('Write block must include range and 2D values.');
    }

    return {
      prose: text.replace(writeBlockPattern, '').trim(),
      write: {
        range: write.range,
        values: write.values,
        description: typeof write.description === 'string' ? write.description : 'Update sheet data',
      },
      error: '',
    };
  } catch (x) {
    return {
      prose: text.trim(),
      write: null,
      error: x.message || 'The sheet write block could not be parsed.',
    };
  }
}

function SetupScreen({ onReady }) {
  const [authError, setAuthError] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let disposed = false;

    loadGsiScript()
      .then(() => {
        if (!disposed) {
          setReady(true);
        }
      })
      .catch(() => {
        if (!disposed) {
          setAuthError('Google sign-in could not be loaded. Check your connection and refresh.');
        }
      });

    return () => {
      disposed = true;
    };
  }, []);

  function handleSignIn() {
    setAuthError('');

    const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;

    if (!clientId) {
      setAuthError('Missing NEXT_PUBLIC_GOOGLE_CLIENT_ID. Add it to your environment first.');
      return;
    }

    const tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: sheetsScope,
      callback: async (response) => {
        if (response.error || !response.access_token) {
          setAuthError('Google sign-in was cancelled or failed.');
          return;
        }

        try {
          const profile = await fetchGoogleJson(
            'https://www.googleapis.com/oauth2/v3/userinfo',
            response.access_token,
          );

          onReady({
            email: profile.email || 'Google user',
            token: response.access_token,
          });
        } catch {
          onReady({
            email: 'Google user',
            token: response.access_token,
          });
        }
      },
    });

    tokenClient.requestAccessToken({ prompt: 'consent' });
  }

  return (
    <main className="setup-shell">
      <section className="setup-panel">
        <p className="eyebrow">TrainingAgent</p>
        <h1>Connect Google Sheets.</h1>
        <p>
          Sign in with Google to load a spreadsheet. Your Google token stays in
          browser memory and clears on reload or sign out.
        </p>
        <button className="primary-button" type="button" disabled={!ready} onClick={handleSignIn}>
          {ready ? 'Sign in with Google' : 'Loading Google sign-in'}
        </button>
        {authError ? <p className="error-text">{authError}</p> : null}
      </section>
    </main>
  );
}

function ValuesPreview({ values }) {
  const width = values.reduce((x, y) => Math.max(x, y.length), 0);

  if (!values.length || !width) {
    return <p className="empty-state">No values supplied.</p>;
  }

  return (
    <div className="values-preview">
      <table>
        <tbody>
          {values.map((row, rowIndex) => (
            <tr key={`write-row-${rowIndex}`}>
              {Array.from({ length: width }).map((_, columnIndex) => (
                <td key={`write-cell-${rowIndex}-${columnIndex}`}>{row[columnIndex] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SheetPreview({ values }) {
  const rows = values.slice(0, 12);
  const width = useMemo(
    () => rows.reduce((x, y) => Math.max(x, y.length), 0),
    [rows],
  );

  if (!values.length) {
    return <p className="empty-state">The selected range is empty.</p>;
  }

  return (
    <div className="sheet-preview" aria-label="Loaded sheet preview">
      <table>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={`row-${rowIndex}`}>
              {Array.from({ length: width }).map((_, columnIndex) => (
                <td key={`cell-${rowIndex}-${columnIndex}`}>{row[columnIndex] || ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SheetMind({ email, token, onSignOut }) {
  const [sheetUrl, setSheetUrl] = useState('');
  const [sheetData, setSheetData] = useState([]);
  const [sheetTitle, setSheetTitle] = useState('');
  const [sheetId, setSheetId] = useState('');
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [sheetLoading, setSheetLoading] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const chatEndRef = useRef(null);
  const [bubbles, setBubbles] = useState([
    {
      id: 'welcome',
      type: 'system',
      text: 'Signed in. Paste a Google Sheet URL or ID to load your first sheet.',
    },
  ]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [bubbles]);

  async function refreshSheetData(nextSheetId) {
    const valuesUrl = `https://sheets.googleapis.com/v4/spreadsheets/${nextSheetId}/values/${encodeURIComponent(sheetRange)}`;
    const values = await fetchGoogleJson(valuesUrl, token);
    const nextValues = values.values || [];

    setSheetData(nextValues);
    return nextValues;
  }

  async function handleLoadSheet(event) {
    event.preventDefault();

    const nextSheetId = extractSheetId(sheetUrl);

    if (!nextSheetId) {
      setBubbles((x) => [
        ...x,
        {
          id: createBubbleId(),
          type: 'system',
          tone: 'error',
          text: 'Enter a valid Google Sheets URL or spreadsheet ID.',
        },
      ]);
      return;
    }

    setSheetLoading(true);

    try {
      const metadataUrl = `https://sheets.googleapis.com/v4/spreadsheets/${nextSheetId}?fields=properties.title`;
      const valuesUrl = `https://sheets.googleapis.com/v4/spreadsheets/${nextSheetId}/values/${encodeURIComponent(sheetRange)}`;
      const [metadata, values] = await Promise.all([
        fetchGoogleJson(metadataUrl, token),
        fetchGoogleJson(valuesUrl, token),
      ]);
      const nextTitle = metadata.properties?.title || 'Untitled spreadsheet';
      const nextValues = values.values || [];

      setSheetId(nextSheetId);
      setSheetTitle(nextTitle);
      setSheetData(nextValues);
      setBubbles((x) => [
        ...x,
        {
          id: createBubbleId(),
          type: 'system',
          text: `Loaded "${nextTitle}" from ${sheetRange}.`,
        },
        {
          id: createBubbleId(),
          type: 'sheet-preview',
          title: nextTitle,
          values: nextValues,
        },
      ]);
    } catch (x) {
      setBubbles((y) => [
        ...y,
        {
          id: createBubbleId(),
          type: 'system',
          tone: 'error',
          text: x.message || 'Sheet could not be loaded.',
        },
      ]);
    } finally {
      setSheetLoading(false);
    }
  }

  async function handleSendMessage(event) {
    event.preventDefault();

    const content = input.trim();

    if (!content || loading) {
      return;
    }

    const nextMessages = [
      ...messages,
      {
        role: 'user',
        content,
      },
    ];
    const typingId = createBubbleId();

    setInput('');
    setLoading(true);
    setMessages(nextMessages);
    setBubbles((x) => [
      ...x,
      {
        id: createBubbleId(),
        type: 'message',
        role: 'user',
        text: content,
      },
      {
        id: typingId,
        type: 'typing',
      },
    ]);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: nextMessages,
          sheetData,
          sheetTitle,
          sheetId,
        }),
      });
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.error || 'TrainingAgent could not respond.');
      }

      const text = data.text || '';
      const parsedWrite = parseSheetWrite(text);
      const nextBubbles = (x) => {
        const baseBubbles = x.filter((y) => y.id !== typingId);

        if (parsedWrite.prose) {
          baseBubbles.push({
            id: createBubbleId(),
            type: 'message',
            role: 'assistant',
            text: parsedWrite.prose,
          });
        }

        if (parsedWrite.write) {
          baseBubbles.push({
            id: createBubbleId(),
            type: 'write-confirm',
            status: 'pending',
            write: parsedWrite.write,
          });
        }

        if (parsedWrite.error) {
          baseBubbles.push({
            id: createBubbleId(),
            type: 'system',
            tone: 'error',
            text: parsedWrite.error,
          });
        }

        if (!parsedWrite.prose && !parsedWrite.write && !parsedWrite.error) {
          baseBubbles.push({
            id: createBubbleId(),
            type: 'message',
            role: 'assistant',
            text: 'No response text was returned.',
          });
        }

        return baseBubbles;
      };

      setMessages([
        ...nextMessages,
        {
          role: 'assistant',
          content: text,
        },
      ]);
      setBubbles(nextBubbles);
    } catch (x) {
      setBubbles((y) => [
        ...y.filter((z) => z.id !== typingId),
        {
          id: createBubbleId(),
          type: 'system',
          tone: 'error',
          text: x.message || 'TrainingAgent could not respond.',
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirmWrite(bubbleId, write) {
    if (!sheetId) {
      setBubbles((x) => x.map((y) => (y.id === bubbleId
        ? { ...y, status: 'failed', error: 'Load a sheet before confirming writes.' }
        : y)));
      return;
    }

    setBubbles((x) => x.map((y) => (y.id === bubbleId ? { ...y, status: 'writing', error: '' } : y)));

    try {
      const updateUrl =
        `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(write.range)}?valueInputOption=USER_ENTERED`;

      await sendGoogleJson(updateUrl, token, {
        range: write.range,
        majorDimension: 'ROWS',
        values: write.values,
      });
      const refreshedValues = await refreshSheetData(sheetId);
      setBubbles((x) => [
        ...x.map((y) => {
          if (y.id === bubbleId) {
            return { ...y, status: 'confirmed', error: '' };
          }

          if (y.type === 'sheet-preview') {
            return { ...y, values: refreshedValues };
          }

          return y;
        }),
        {
          id: createBubbleId(),
          type: 'system',
          text: `Updated ${write.range} and refreshed ${sheetRange}.`,
        },
      ]);
    } catch (x) {
      setBubbles((y) => y.map((z) => (z.id === bubbleId
        ? { ...z, status: 'failed', error: x.message || 'Sheet write failed.' }
        : z)));
    }
  }

  function handleCancelWrite(bubbleId) {
    setBubbles((x) => x.map((y) => (y.id === bubbleId ? { ...y, status: 'cancelled' } : y)));
  }

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <p className="eyebrow">TrainingAgent</p>
          <h1>Sheets workspace</h1>
        </div>
        <div className="user-actions">
          <span className="user-pill">{email}</span>
          <button className="ghost-button icon-button" type="button" onClick={() => setShowSettings(true)}>
            Settings
          </button>
        </div>
      </header>

      <form className="sheet-bar" onSubmit={handleLoadSheet}>
        <input
          aria-label="Google Sheet URL or ID"
          placeholder="Paste Google Sheet URL or ID"
          value={sheetUrl}
          onChange={(x) => setSheetUrl(x.target.value)}
        />
        <button className="primary-button compact" type="submit" disabled={sheetLoading}>
          {sheetLoading ? 'Loading' : 'Load'}
        </button>
      </form>

      {sheetTitle ? (
        <section className="sheet-summary" aria-label="Current sheet">
          <span>{sheetTitle}</span>
          <code>{sheetId}</code>
          <span>{sheetData.length} rows loaded</span>
        </section>
      ) : null}

      <section className="chat-panel" aria-label="Sheet activity">
        {bubbles.map((bubble) => {
          if (bubble.type === 'message') {
            return (
              <article className={`bubble message-bubble ${bubble.role}`} key={bubble.id}>
                {bubble.text}
              </article>
            );
          }

          if (bubble.type === 'typing') {
            return (
              <div className="bubble typing-bubble" key={bubble.id} aria-label="TrainingAgent is typing">
                <span />
                <span />
                <span />
              </div>
            );
          }

          if (bubble.type === 'sheet-preview') {
            return (
              <article className="bubble preview-bubble" key={bubble.id}>
                <div className="bubble-title">{bubble.title}</div>
                <SheetPreview values={bubble.values} />
              </article>
            );
          }

          if (bubble.type === 'write-confirm') {
            return (
              <article className={`bubble write-confirm ${bubble.status}`} key={bubble.id}>
                <div className="write-header">
                  <div>
                    <div className="bubble-title">{bubble.write.description}</div>
                    <p>Range: <code>{bubble.write.range}</code></p>
                  </div>
                  <span className="write-status">{bubble.status}</span>
                </div>
                <ValuesPreview values={bubble.write.values} />
                {bubble.error ? <p className="error-text">{bubble.error}</p> : null}
                <div className="write-actions">
                  <button
                    className="primary-button compact"
                    disabled={bubble.status !== 'pending'}
                    type="button"
                    onClick={() => handleConfirmWrite(bubble.id, bubble.write)}
                  >
                    Confirm
                  </button>
                  <button
                    className="ghost-button"
                    disabled={bubble.status !== 'pending'}
                    type="button"
                    onClick={() => handleCancelWrite(bubble.id)}
                  >
                    Cancel
                  </button>
                </div>
              </article>
            );
          }

          return (
            <div className={`bubble system-bubble ${bubble.tone || ''}`} key={bubble.id}>
              {bubble.text}
            </div>
          );
        })}
        <div ref={chatEndRef} />
      </section>

      <form className="input-bar" onSubmit={handleSendMessage}>
        <textarea
          aria-label="Message TrainingAgent"
          disabled={loading}
          placeholder={sheetId ? 'Ask about this sheet' : 'Load a sheet, then ask a question'}
          rows={1}
          value={input}
          onChange={(x) => setInput(x.target.value)}
          onKeyDown={(x) => {
            if (x.key === 'Enter' && !x.shiftKey) {
              x.preventDefault();
              handleSendMessage(x);
            }
          }}
        />
        <button className="primary-button compact" type="submit" disabled={!input.trim() || loading}>
          {loading ? 'Sending' : 'Send'}
        </button>
      </form>

      {showSettings ? (
        <div className="settings-scrim" role="presentation" onClick={() => setShowSettings(false)}>
          <section
            aria-label="Settings"
            className="settings-sheet"
            onClick={(x) => x.stopPropagation()}
          >
            <div className="settings-header">
              <h2>Settings</h2>
              <button className="ghost-button" type="button" onClick={() => setShowSettings(false)}>
                Close
              </button>
            </div>
            <dl className="settings-list">
              <div>
                <dt>Signed in</dt>
                <dd>{email}</dd>
              </div>
              <div>
                <dt>Sheet</dt>
                <dd>{sheetTitle || 'No sheet loaded'}</dd>
              </div>
              <div>
                <dt>Range</dt>
                <dd>{sheetRange}</dd>
              </div>
            </dl>
            <button className="primary-button danger-button" type="button" onClick={onSignOut}>
              Sign out
            </button>
          </section>
        </div>
      ) : null}
    </main>
  );
}

export default function Home() {
  const [session, setSession] = useState(null);

  if (!session) {
    return <SetupScreen onReady={setSession} />;
  }

  return (
    <SheetMind
      email={session.email}
      token={session.token}
      onSignOut={() => setSession(null)}
    />
  );
}
