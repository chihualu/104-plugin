import { useRef, useState } from 'react';
import { Toast } from 'antd-mobile';
import { Copy, ExternalLink, Maximize2, Minimize2 } from 'lucide-react';
import { divIcon } from 'leaflet';
import { MapContainer, Marker, TileLayer, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';

const pin = divIcon({
  className: 'booking-pin', iconSize: [28, 28], iconAnchor: [14, 32],
});

function ExpandOnTap({ expand }: { expand: () => void }) {
  useMapEvents({ click: expand });
  return null;
}

export default function BookingMap({ lat, lng }: { lat: number; lng: number }) {
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const text = useRef<HTMLSpanElement>(null);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return <div className="paper booking-coords">未提供有效座標</div>;
  }
  const coords = lat + ', ' + lng;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(coords);
      Toast.show('已複製座標');
    } catch {
      if (text.current) {
        const range = document.createRange();
        range.selectNodeContents(text.current);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
      Toast.show('無法自動複製，請長按座標複製');
    }
  };
  const resize = (next: boolean) => {
    setFailed(false);
    setExpanded(next);
  };
  return <section className="paper booking-place" aria-label="預約打卡位置">
    <div className={'booking-map' + (expanded ? ' expanded' : '')}>
      <MapContainer key={String(expanded)} center={[lat,lng]} zoom={16}
        zoomControl={expanded} dragging={expanded} touchZoom={expanded}
        doubleClickZoom={expanded} scrollWheelZoom={false} keyboard={expanded} boxZoom={false}>
        <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          eventHandlers={{ tileerror: () => setFailed(true) }}/>
        <Marker position={[lat,lng]} icon={pin} interactive={false} keyboard={false} />
        {!expanded && <ExpandOnTap expand={() => resize(true)} />}
      </MapContainer>
      <button type="button" aria-expanded={expanded} aria-label={expanded ? '縮小地圖' : '放大地圖'}
        onClick={() => resize(!expanded)}>
        {expanded ? <Minimize2 size={19}/> : <Maximize2 size={19}/>}
      </button>
    </div>
    {failed && <small role="status">地圖載入不完整，請參考下方座標。</small>}
    <div className="booking-coords">
      <span ref={text}>{coords}</span>
      <button type="button" aria-label="複製座標" onClick={copy}><Copy size={17}/> 複製</button>
    </div>
    <a href={'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(lat + ',' + lng)}
      target="_blank" rel="noopener noreferrer">在 Google 地圖開啟 <ExternalLink size={16}/></a>
  </section>;
}
