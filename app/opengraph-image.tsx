import { ImageResponse } from 'next/og';

export const alt = 'SUM — Dividí gastos, sorteos y planes de grupo en un link';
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
          backgroundColor: '#0a0a0a',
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
            backgroundColor: '#111114',
            border: '2px solid #27272a',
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
                color: '#f4f4f5',
                fontSize: 96,
                fontWeight: 800,
                letterSpacing: '-0.05em',
                lineHeight: 1,
              }}
            >
              <span>SUM</span>
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 9999,
                  backgroundColor: '#10b981',
                  marginLeft: 8,
                }}
              />
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                border: '1px solid #27272a',
                backgroundColor: '#09090b',
                borderRadius: 9999,
                padding: '10px 20px',
                color: '#a1a1aa',
                fontSize: 22,
                fontWeight: 600,
              }}
            >
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 9999,
                  backgroundColor: '#10b981',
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
                color: '#f4f4f5',
                fontSize: 46,
                fontWeight: 700,
                letterSpacing: '-0.02em',
                lineHeight: 1.2,
                maxWidth: 920,
              }}
            >
              Dividí gastos, sorteos y planes de grupo en un link
            </div>

            <div
              style={{
                display: 'flex',
                gap: 14,
              }}
            >
              {['Gastos y fórmulas', 'Saldos mínimos', 'Sorteos con ruleta'].map(
                (label) => (
                  <div
                    key={label}
                    style={{
                      display: 'flex',
                      backgroundColor: '#18181b',
                      border: '1px solid #27272a',
                      borderRadius: 14,
                      padding: '12px 22px',
                      color: '#d4d4d8',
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
