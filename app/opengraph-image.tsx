import { ImageResponse } from 'next/og';

export const alt = 'SUM — Gastos, sorteos y planes de grupo en un link';
export const size = {
  width: 1200,
  height: 630,
};
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          backgroundColor: '#151212',
          padding: 64,
          fontFamily: 'sans-serif',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            width: '100%',
            height: '100%',
            backgroundColor: '#1E1A1A',
            border: '2px solid #362D2D',
            borderRadius: 32,
            padding: 56,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                color: '#F4EFEA',
                fontSize: 96,
                fontWeight: 800,
                letterSpacing: '-0.04em',
                lineHeight: 1,
              }}
            >
              <span>SUM</span>
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 9999,
                  backgroundColor: '#BD3634',
                  marginLeft: 8,
                }}
              />
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                border: '1px solid #362D2D',
                backgroundColor: '#151212',
                borderRadius: 9999,
                padding: '10px 20px',
                color: '#A89E9A',
                fontSize: 22,
                fontWeight: 600,
              }}
            >
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 9999,
                  backgroundColor: '#BD3634',
                }}
              />
              <span>Grupos en un link</span>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 28,
            }}
          >
            <div
              style={{
                color: '#F4EFEA',
                fontSize: 46,
                fontWeight: 700,
                letterSpacing: '-0.015em',
                lineHeight: 1.2,
                maxWidth: 920,
              }}
            >
              Gastos, sorteos y planes de grupo en un link
            </div>

            <div
              style={{
                display: 'flex',
                gap: 14,
              }}
            >
              {['Gastos y fórmulas', 'Saldos mínimos', 'Sorteos'].map(
                (label) => (
                  <div
                    key={label}
                    style={{
                      display: 'flex',
                      backgroundColor: '#282222',
                      border: '1px solid #362D2D',
                      borderRadius: 14,
                      padding: '12px 22px',
                      color: '#F4EFEA',
                      fontSize: 22,
                      fontWeight: 600,
                    }}
                  >
                    {label}
                  </div>
                )
              )}
            </div>
          </div>
        </div>
      </div>
    ),
    { ...size }
  );
}
