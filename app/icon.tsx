import { ImageResponse } from 'next/og';

export const size = {
  width: 32,
  height: 32,
};

export const contentType = 'image/png';

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#0a0a0a',
          borderRadius: 7,
          position: 'relative',
          fontFamily: 'sans-serif',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            color: '#f4f4f5',
            fontSize: 21,
            fontWeight: 800,
            letterSpacing: '-0.04em',
            lineHeight: 1,
          }}
        >
          <span>S</span>
          <span
            style={{
              width: 5,
              height: 5,
              borderRadius: 9999,
              backgroundColor: '#10b981',
              marginLeft: 1,
            }}
          />
        </div>
      </div>
    ),
    { ...size }
  );
}
