import {useParams} from "react-router-dom";
import {useState, useEffect} from "react";
import BitacoraDetailPage from "./BitacoraDetailPage";
import OldBitacoraDetailPage from "./OldBitacoraDetailPage";
import LoadingScreen from "../LoadingScreen";

const BitacoraRouter = ({edited}) => {
  const {id} = useParams();
  const [bitacora, setBitacora] = useState(null);
  const [loading, setLoading] = useState(true);
  const baseUrl = import.meta.env.VITE_BASE_URL;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setBitacora(null);

    const fetchBitacora = async () => {
      try {
        const response = await fetch(`${baseUrl}/bitacora/${id}`, {
          method: "GET",
          credentials: "include",
        });
        if (response.ok) {
          const data = await response.json();
          if (!cancelled) setBitacora(data);
        } else {
          console.error("Failed to fetch bitácora:", response.statusText);
        }
      } catch (e) {
        console.error("Error fetching bitácora:", e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchBitacora();
    return () => {
      cancelled = true;
    };
  }, [id, baseUrl]);

  if (loading) return <LoadingScreen />;
  if (!bitacora) return <p>Error: Bitácora no encontrada</p>;

  const oldBitacorasCount = import.meta.env.VITE_OLD_BITACORAS_COUNT;

  return parseInt(bitacora.bitacora_id) <= oldBitacorasCount ? (
    <OldBitacoraDetailPage key={id} edited={edited} />
  ) : (
    <BitacoraDetailPage key={id} edited={edited} />
  );
};

export default BitacoraRouter;
