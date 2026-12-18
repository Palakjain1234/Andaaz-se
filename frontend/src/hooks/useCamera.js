import { useCallback, useEffect, useRef, useState } from 'react';

function getCameraErrorMessage(err) {
  if (!err) return 'Unable to access the camera.';
  switch (err.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Camera permission was denied. Please allow camera access in your browser settings and try again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera was found on this device. Connect a camera and try again.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Your camera is currently being used by another application. Close other apps using the camera and retry.';
    case 'OverconstrainedError':
      return 'The selected camera is unavailable. Switching back to the default camera may help.';
    case 'SecurityError':
      return 'Camera access requires a secure connection (HTTPS or localhost).';
    default:
      return err.message || 'Could not start the camera. Please check your device settings.';
  }
}

/**
 * Manages a single live camera MediaStream used for both preview and
 * HTML canvas JPEG photo capture, plus multi-camera switching and safe cleanup.
 */
export function useCamera() {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const canvasRef = useRef(null);

  const [status, setStatus] = useState('idle'); // 'idle' | 'requesting' | 'active' | 'denied' | 'error' | 'unsupported'
  const [error, setError] = useState(null);
  const [devices, setDevices] = useState([]);
  const [activeDeviceId, setActiveDeviceId] = useState(null);

  const isSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setStatus((prev) => (prev === 'unsupported' ? prev : 'idle'));
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = allDevices.filter((d) => d.kind === 'videoinput');
      setDevices(videoInputs);
      return videoInputs;
    } catch {
      return [];
    }
  }, []);

  const startCamera = useCallback(
    async (requestedDeviceId = null) => {
      if (!isSupported) {
        setStatus('unsupported');
        setError(
          'Your browser does not support live camera access. Please use a modern browser over HTTPS or localhost.'
        );
        return false;
      }

      setStatus('requesting');
      setError(null);

      // Stop any existing camera tracks before opening a new one
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }

      const videoConstraints = requestedDeviceId
        ? {
            deviceId: { exact: requestedDeviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          }
        : {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          };

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        streamRef.current = stream;

        const activeTrack = stream.getVideoTracks()[0];
        const trackSettings = activeTrack?.getSettings?.();
        if (trackSettings?.deviceId) {
          setActiveDeviceId(trackSettings.deviceId);
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          try {
            await videoRef.current.play();
          } catch {
            // Autoplay might resolve via onLoadedMetadata; safe to ignore here
          }
        }

        setStatus('active');
        await refreshDevices();
        return true;
      } catch (err) {
        const isPermissionDenied =
          err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
        setStatus(isPermissionDenied ? 'denied' : 'error');
        setError(getCameraErrorMessage(err));
        return false;
      }
    },
    [isSupported, refreshDevices]
  );

  const switchCamera = useCallback(async () => {
    const videoInputs = devices.length > 0 ? devices : await refreshDevices();
    if (videoInputs.length < 2) return false;

    const currentIndex = videoInputs.findIndex(
      (d) => d.deviceId === activeDeviceId
    );
    const nextIndex = (currentIndex + 1) % videoInputs.length;
    const nextDevice = videoInputs[nextIndex];

    return startCamera(nextDevice.deviceId);
  }, [activeDeviceId, devices, refreshDevices, startCamera]);

  /**
   * Captures a JPEG frame from the active preview video element using an HTML canvas.
   * Does not interrupt audio recording or stop the camera stream.
   */
  const capturePhoto = useCallback(async (quality = 0.88) => {
    const video = videoRef.current;
    if (!video || !streamRef.current || video.readyState < 2) {
      return null;
    }

    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;

    if (!canvasRef.current) {
      canvasRef.current = document.createElement('canvas');
    }

    const canvas = canvasRef.current;
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, width, height);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const blob = await new Promise((resolve) =>
      canvas.toBlob((result) => resolve(result), 'image/jpeg', quality)
    );

    return {
      dataUrl,
      blob,
      mimeType: 'image/jpeg',
      width,
      height,
    };
  }, []);

  // Re-attach stream if video element mounts after stream became active
  useEffect(() => {
    if (status === 'active' && videoRef.current && streamRef.current) {
      if (videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
      }
    }
  }, [status]);

  // Listen for camera device changes (plug/unplug)
  useEffect(() => {
    if (!navigator.mediaDevices?.addEventListener) return undefined;
    const handleDeviceChange = () => {
      refreshDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener(
        'devicechange',
        handleDeviceChange
      );
    };
  }, [refreshDevices]);

  // Release camera tracks on unmount
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const getStream = useCallback(() => streamRef.current, []);

  return {
    videoRef,
    status,
    error,
    devices,
    activeDeviceId,
    canSwitchCamera: devices.length > 1 && status === 'active',
    isCameraActive: status === 'active',
    isSupported,
    getStream,
    startCamera,
    stopCamera,
    switchCamera,
    capturePhoto,
  };
}
