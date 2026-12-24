import { ImageResponse } from 'next/og';

export const size = {
  width: 180,
  height: 180,
};

export const contentType = 'image/png';

export default function AppleIcon() {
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
          fontFamily: 'sans-serif',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            color: '#f4f4f5',
            fontSize: 108,
            fontWeight: 800,
            letterSpacing: '-0.05em',
            lineHeight: 1,
          }}
        >
          <span>S</span>
          <span
            style={{
              width: 22,
              height: 22,
              borderRadius: 9999,
              backgroundColor: '#10b981',
              marginLeft: 4,
            }}
          />
        </div>
      </div>
    ),
    { ...size }
  );
}
