// A web page in small, as a sign for one that an agent has open: its window with the site's address, and the
// agent's own pointer. What is on the page is not shown, as the Mac app never lets this app read it.

const short = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text;

/** `name` is whose pointer it is. */
export function PagePicture(props: { site: string; name?: string }) {
  const name = props.name && short(props.name, 14);
  return (
    <svg
      className="page-picture"
      viewBox="0 0 320 146"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <rect className="page-ground" width="320" height="146" />
      <rect className="page-shade" width="320" height="22" />
      <g className="page-dots">
        <circle cx="12" cy="11" r="3" />
        <circle cx="22" cy="11" r="3" />
        <circle cx="32" cy="11" r="3" />
      </g>
      <rect className="page-sheet" x="46" y="5" width="150" height="12" rx="6" />
      <text className="page-site" x="54" y="14">
        {short(props.site, 32)}
      </text>
      <rect className="page-words" x="16" y="37" width="137" height="11" rx="4" />
      {[16, 115, 214].map((x) => (
        <g key={x}>
          <rect className="page-sheet" x={x} y="60" width="90" height="70" rx="8" />
          <rect className="page-shade" x={x + 4} y="64" width="82" height="42" rx="5" />
          <rect className="page-words" x={x + 6} y="114" width="50" height="6" rx="3" />
        </g>
      ))}
      <path className="page-pointer" d="M82 84l3 15 4-5 7-1z" />
      {name && (
        <>
          <rect
            className="page-pointer"
            x="94"
            y="96"
            width={12 + name.length * 4}
            height="14"
            rx="7"
          />
          <text className="page-who" x="100" y="106">
            {name}
          </text>
        </>
      )}
    </svg>
  );
}
