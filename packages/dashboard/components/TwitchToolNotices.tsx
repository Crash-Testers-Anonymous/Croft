/** The warnings every Twitch tool page shows: a refused action, core down, a missing permission. */
export function TwitchToolNotices({
  problem,
  unreachable,
  missing = [],
}: {
  problem?: string;
  unreachable?: string | null;
  missing?: string[];
}) {
  return (
    <>
      {problem ? (
        <div className="callout danger" role="alert">
          <div>{problem}</div>
        </div>
      ) : null}
      {unreachable ? (
        <div className="callout danger">
          <div>
            <b>core unreachable.</b> {unreachable}
          </div>
        </div>
      ) : null}
      {missing.length ? (
        <div className="callout danger">
          <div>
            <b>Reconnect Twitch on the Platforms page.</b> This needs: {missing.join(', ')}.
          </div>
        </div>
      ) : null}
    </>
  );
}
