import { useState, useEffect, useRef } from 'react';
import { MapContainer, TileLayer, Marker, useMapEvents } from 'react-leaflet';
import { Button, Form, Input, Space } from 'antd-mobile';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

// Fix Leaflet icon issue
delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
});

interface Props {
  value?: { lat: number; lng: number };
  defaultValue?: { lat: number; lng: number };
  initialAccuracy?: number;
  onChange: (val: { lat: number; lng: number }) => void;
  onUserPick?: () => void; // 使用者實際選了地點（非 init fallback）時呼叫
}

const LocationMarker = ({ position, onChange }: { position: L.LatLng, onChange: (pos: L.LatLng) => void }) => {
  const map = useMapEvents({
    click(e) {
      onChange(e.latlng);
      map.flyTo(e.latlng, map.getZoom());
    },
  });

  return position ? <Marker position={position} /> : null;
};

export default function LocationPicker({ value, defaultValue, onChange, onUserPick, initialAccuracy }: Props) {
  const [pos, setPos] = useState<L.LatLng | null>(null);
  const [gps,setGps] = useState(initialAccuracy);
  const [locating,setLocating] = useState(false);
  const [chosen,setChosen] = useState(Boolean(value || defaultValue));
  const mapRef = useRef<L.Map>(null);

  useEffect(() => {
    if (value) {
      setPos(new L.LatLng(value.lat, value.lng));
    } else if (defaultValue) {
        setPos(new L.LatLng(defaultValue.lat, defaultValue.lng));
        onChange(defaultValue);
    } else {
        // Fallback: Taipei 101，確保無 value/defaultValue 時地圖仍能初始化
        const fallback = new L.LatLng(25.033964, 121.564468);
        setPos(fallback);
        onChange({ lat: fallback.lat, lng: fallback.lng });
    }
  }, []); // Init only

  useEffect(() => {
      if (value && (!pos || value.lat !== pos.lat || value.lng !== pos.lng)) {
          setPos(new L.LatLng(value.lat, value.lng));
          if (mapRef.current) {
              mapRef.current.flyTo([value.lat, value.lng], 15);
          }
      }
  }, [value]);

  const handleMapClick = (newPos: L.LatLng) => {
    setChosen(true);
    setGps(undefined);
    setPos(newPos);
    onChange({ lat: newPos.lat, lng: newPos.lng });
    onUserPick?.(); // 使用者主動選地點（點地圖/公司預設/目前位置/輸入），用以區分 init fallback
  };

  const handleReset = () => {
      if (defaultValue) {
          const newPos = new L.LatLng(defaultValue.lat, defaultValue.lng);
          handleMapClick(newPos);
          if (mapRef.current) {
              mapRef.current.flyTo([defaultValue.lat, defaultValue.lng], 15);
          }
      }
  };

  const handleCurrentLocation = () => {
      if (!navigator.geolocation) {
          alert('瀏覽器不支援定位');
          return;
      }
      setLocating(true);
      navigator.geolocation.getCurrentPosition(
          (position) => {
              const { latitude, longitude } = position.coords;
              const newPos = new L.LatLng(latitude, longitude);
              handleMapClick(newPos);
              setGps(position.coords.accuracy);
              setLocating(false);
              if (mapRef.current) {
                  mapRef.current.flyTo([latitude, longitude], 15);
              }
          },
          () => {
              setLocating(false);
              alert('定位失敗，請確認定位權限。原選取位置未變更。');
          }, { timeout: 12000 }
      );
  };

  const handleInputChange = (key: 'lat' | 'lng', val: string) => {
      const num = parseFloat(val);
      if (!isNaN(num) && pos) {
          const newPos = key === 'lat' ? new L.LatLng(num, pos.lng) : new L.LatLng(pos.lat, num);
          handleMapClick(newPos);
      }
  };

  if (!pos) return <div>載入地圖中…</div>;

  return (
    <div>
      <p className="location-state" role="status">{locating ? '定位中…' : gps != null ? '目前位置 · 精度約 ' + Math.round(gps) + ' 公尺' :
        defaultValue && defaultValue.lat === pos.lat && defaultValue.lng === pos.lng ? '公司預設位置' : chosen ? '自訂位置' : '請在地圖選擇位置'}</p>
      <div style={{ height: 'clamp(180px, 30dvh, 300px)', marginBottom: 10, borderRadius: 8, overflow: 'hidden', border: '1px solid rgba(0, 0, 0, 0.12)' }}>
        <MapContainer 
            center={pos} 
            zoom={15} 
            style={{ height: '100%', width: '100%' }}
            ref={mapRef}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            // 全站是 Referrer-Policy: no-referrer（helmet 預設），但 OSM 圖磚政策規定必須帶 Referer，
            // 沒帶會回「Access blocked」圖磚。只對圖磚放寬為送 origin（不含路徑/hash）。
            referrerPolicy="strict-origin-when-cross-origin"
          />
          <LocationMarker position={pos} onChange={handleMapClick} />
        </MapContainer>
      </div>

      <Space align='center' style={{ marginBottom: 10 }}>
        <Button disabled={!defaultValue || locating} fill='outline' onClick={handleReset}>公司預設</Button>
        <Button loading={locating} fill='outline' onClick={handleCurrentLocation}>目前位置</Button>
      </Space>

      <div style={{ display: 'flex', gap: 10 }}>
          <Form.Item label='緯度 (Lat)' style={{ flex: 1 }}>
            <Input 
                type='number' 
                value={pos.lat.toString()} 
                onChange={v => handleInputChange('lat', v)} 
            />
          </Form.Item>
          <Form.Item label='經度 (Lng)' style={{ flex: 1 }}>
            <Input 
                type='number' 
                value={pos.lng.toString()} 
                onChange={v => handleInputChange('lng', v)} 
            />
          </Form.Item>
      </div>
    </div>
  );
}
