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
          backgroundColor: '#151212',
          borderRadius: 7,
          fontFamily: 'sans-serif',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            color: '#F4EFEA',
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
              backgroundColor: '#BD3634',
              marginLeft: 1,
            }}
          />
        </div>
      </div>
    ),
    { ...size }
  );
}
