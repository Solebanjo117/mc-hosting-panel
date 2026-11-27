import { useEffect, useState } from 'react';
import { scramble, segStyle } from '../../mcText.js';

/** Texto mágico (§k / <obfuscated>) como en el juego: letras al azar que cambian sin parar. */
export function Obfuscated({ text, style }) {
  const [shown, setShown] = useState(() => scramble(text));
  useEffect(() => {
    setShown(scramble(text));
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    const t = setInterval(() => setShown(scramble(text)), 70);
    return () => clearInterval(t);
  }, [text]);
  return (
    <span style={style} title={`Texto mágico: en el juego se ve así. Debajo dice "${text}"`}>
      {shown}
    </span>
  );
}

/** Segmentos con estilo (de parseMc o parseMini) dibujados como en el juego. */
export function Segments({ segs }) {
  return (
    <>
      {segs.map((s, i) =>
        s.obf ? (
          <Obfuscated key={i} text={s.text} style={segStyle(s)} />
        ) : (
          <span key={i} style={segStyle(s)}>
            {s.text}
          </span>
        )
      )}
    </>
  );
}
