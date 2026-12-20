import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import Header from '../components/Header.jsx';
import CameraPreview from '../components/CameraPreview.jsx';
import AudioRecorder from '../components/AudioRecorder.jsx';
import TranscriptPanel from '../components/TranscriptPanel.jsx';
import AutonomousTimeline from '../components/AutonomousTimeline.jsx';
import RecipeView from '../components/RecipeView.jsx';
import VideoProofView from '../components/VideoProofView.jsx';
import CookingControls from '../components/CookingControls.jsx';
import VideoUploadPanel from '../components/VideoUploadPanel.jsx';
import { useCamera } from '../hooks/useCamera.js';
import { useAudioRecorder } from '../hooks/useAudioRecorder.js';
import { useLiveTranscription } from '../hooks/useLiveTranscription.js';
import { useVideoRecorder } from '../hooks/useVideoRecorder.js';

const DEFAULT_API_BASE_URL = 'http://localhost:4000';

const SAMPLE_PREVIEW_RECIPE = {
  hindi: {
    title: 'आलू गोभी मसाला',
    cuisine_tag: 'उत्तर भारतीय',
    servings: '4 लोगों के लिए',
    total_time: '35 मिनट',
    ingredients: [
      { name: 'गोभी के टुकड़े (मध्यम फूलगोभी)', quantity: '1', clarified: true },
      { name: 'आलू (छीलकर कटे हुए)', quantity: '2 मध्यम', clarified: false },
      { name: 'सरसों का तेल', quantity: '2 बड़े चम्मच', clarified: false },
      { name: 'साबुत जीरा', quantity: '1 छोटा चम्मच', clarified: false },
      { name: 'बारीक कटा अदरक', quantity: '1 बड़ा चम्मच', clarified: false },
      { name: 'हरी मिर्च (लंबी कटी)', quantity: '2', clarified: false },
      { name: 'हल्दी पाउडर', quantity: '½ छोटा चम्मच', clarified: false },
      { name: 'कश्मीरी लाल मिर्च पाउडर', quantity: '1 छोटा चम्मच', clarified: false },
      { name: 'नमक', quantity: '1 छोटा चम्मच', confidence: 'low', clarified: false },
      { name: 'ताज़ा हरा धनिया', quantity: '2 बड़े चम्मच', clarified: false },
    ],
    steps: [
      {
        step_number: 1,
        timestamp_sec: 18,
        timestamp_formatted: '00:18',
        instruction:
          'एक भारी कड़ाही में मध्यम-तेज़ आंच पर सरसों का तेल गरम करें। तेल गरम होने पर जीरा, अदरक और हरी मिर्च डालकर 20 सेकंड भूनें।',
        original_speech_excerpts: [
          {
            text: 'सबसे पहले कड़ाही में दो बड़े चम्मच सरसों का तेल गरम करेंगे और जीरा डालेंगे।',
            translation: 'First, heat two tablespoons of mustard oil in the pan and add cumin seeds.',
          },
        ],
      },
      {
        step_number: 2,
        timestamp_sec: 45,
        timestamp_formatted: '00:45',
        instruction:
          'कटे हुए आलू और गोभी डालें। 3 से 4 मिनट तक अच्छी तरह चलाते हुए भूनें जब तक किनारों पर हल्का सुनहरा रंग न आ जाए।',
      },
      {
        step_number: 3,
        timestamp_sec: 72,
        timestamp_formatted: '01:12',
        instruction:
          'हल्दी, कश्मीरी लाल मिर्च और नमक डालकर हल्के हाथ से मिलाएं ताकि मसाले सब्जियों पर समान रूप से लग जाएं।',
        original_speech_excerpts: [
          {
            text: 'अब इसमें हल्दी, कश्मीरी लाल मिर्च और थोड़ा सा नमक अंदाज़ से डाल देंगे।',
            translation: 'Now add turmeric, Kashmiri red chili, and a little salt to taste.',
          },
        ],
      },
      {
        step_number: 4,
        timestamp_sec: 124,
        timestamp_formatted: '02:04',
        instruction:
          'ढककर धीमी आंच पर 15 मिनट पकाएं, बीच में एक बार चला दें। आलू नरम होने पर ताज़ा हरा धनिया डालकर गरमा-गरम परोसें।',
      },
    ],
    tips: ['धीमी आंच पर ढककर पकाने से गोभी अपने भाप में नरम होती है और टूटती नहीं।'],
  },
  english: {
    title: 'Aloo Gobhi Masala',
    cuisine_tag: 'North Indian',
    servings: '4 servings',
    total_time: '35 mins',
    ingredients: [
      { name: 'medium cauliflower, cut into bite-size florets', quantity: '1', clarified: true },
      { name: 'medium potatoes, peeled and cubed', quantity: '2', clarified: false },
      { name: 'mustard oil (or neutral cooking oil)', quantity: '2 tbsp', clarified: false },
      { name: 'whole cumin seeds', quantity: '1 tsp', clarified: false },
      { name: 'fresh ginger, finely julienned', quantity: '1 tbsp', clarified: false },
      { name: 'green chilies, slit lengthwise', quantity: '2', clarified: false },
      { name: 'ground turmeric', quantity: '½ tsp', clarified: false },
      { name: 'Kashmiri red chili powder', quantity: '1 tsp', clarified: false },
      { name: 'kosher salt', quantity: '1 tsp', confidence: 'low', clarified: false },
      { name: 'fresh cilantro, chopped', quantity: '2 tbsp', clarified: false },
    ],
    steps: [
      {
        step_number: 1,
        timestamp_sec: 18,
        timestamp_formatted: '00:18',
        instruction:
          'Heat mustard oil in a wide heavy-bottomed pan over medium-high heat until shimmering. Add cumin seeds, julienned ginger, and slit green chilies, letting them crackle for 20 seconds until fragrant.',
        original_speech_excerpts: [
          {
            text: 'सबसे पहले कड़ाही में दो बड़े चम्मच सरसों का तेल गरम करेंगे और जीरा डालेंगे।',
            translation: 'First, heat two tablespoons of mustard oil in the pan and add cumin seeds.',
          },
        ],
      },
      {
        step_number: 2,
        timestamp_sec: 45,
        timestamp_formatted: '00:45',
        instruction:
          'Toss in the cubed potatoes and cauliflower florets. Stir well for 3 to 4 minutes so every piece is lightly coated in the spiced oil and begins to turn golden at the edges.',
      },
      {
        step_number: 3,
        timestamp_sec: 72,
        timestamp_formatted: '01:12',
        instruction:
          'Sprinkle in the turmeric, Kashmiri red chili powder, and salt. Fold gently to coat the vegetables evenly without breaking the florets.',
        original_speech_excerpts: [
          {
            text: 'अब इसमें हल्दी, कश्मीरी लाल मिर्च और थोड़ा सा नमक अंदाज़ से डाल देंगे।',
            translation: 'Now add turmeric, Kashmiri red chili, and a little salt to taste.',
          },
        ],
      },
      {
        step_number: 4,
        timestamp_sec: 124,
        timestamp_formatted: '02:04',
        instruction:
          'Cover tightly and cook on low heat for 15 minutes, stirring once halfway through, until the potatoes are fork-tender. Finish with chopped fresh cilantro and serve warm.',
      },
    ],
    tips: ['Cooking covered on low heat steams the cauliflower gently so florets hold their shape.'],
  },
};

const SAMPLE_PREVIEW_TRANSCRIPT = [
  {
    id: 'preview-1',
    timestampSeconds: 15,
    timestampFormatted: '00:15',
    text: 'सबसे पहले कड़ाही में दो बड़े चम्मच सरसों का तेल गरम करेंगे और जीरा डालेंगे।',
    translation: 'First, heat two tablespoons of mustard oil in the pan and add cumin seeds.',
  },
  {
    id: 'preview-2',
    timestampSeconds: 45,
    timestampFormatted: '00:45',
    text: 'अब इसमें इतना सा घी डालकर कटे हुए आलू और गोभी को अच्छे से भून लें।',
    translation: 'Now add this much ghee and sauté the cubed potatoes and cauliflower florets well.',
  },
  {
    id: 'preview-3',
    timestampSeconds: 72,
    timestampFormatted: '01:12',
    text: 'आधी चम्मच हल्दी, कश्मीरी लाल मिर्च और थोड़ा सा नमक अंदाज़ से डाल दें।',
    translation: 'Add half a teaspoon of turmeric, Kashmiri red chili powder, and a little salt to taste.',
  },
  {
    id: 'preview-4',
    timestampSeconds: 100,
    timestampFormatted: '01:40',
    text: 'धीमी आंच पर ढककर पंद्रह मिनट पकने दें, बीच में एक बार चला दें।',
    translation: 'Cover and cook on low heat for fifteen minutes, stirring once halfway through.',
  },
  {
    id: 'preview-5',
    timestampSeconds: 124,
    timestampFormatted: '02:04',
    text: 'ऊपर से ताज़ा हरा धनिया और अदरक के लच्छे डालकर गरमा-गरम परोसें।',
    translation: 'Finish with fresh chopped cilantro and ginger juliennes, then serve warm.',
  },
];

const SAMPLE_PREVIEW_OBSERVATIONS = [
  {
    moment_id: 'm-1',
    stage_label: 'Tempering',
    timestamp_start: 15,
    timestamp_formatted: '00:15',
    ingredients: ['Mustard oil', 'cumin seeds'],
    quantities: ['2 tbsp', '1 tsp'],
    evidence_frames: [
      {
        frame_id: 'f-1',
        timestamp: 15,
        timestamp_formatted: '00:15',
        directUrl: '/preview/frame_01_tempering.jpg',
      },
    ],
  },
  {
    moment_id: 'm-2',
    stage_label: 'Sautéing',
    timestamp_start: 45,
    timestamp_formatted: '00:45',
    ingredients: ['Ghee', 'potatoes', 'cauliflower'],
    quantities: ['~2–3 tbsp', '2 + 1'],
    evidence_frames: [
      {
        frame_id: 'f-2',
        timestamp: 45,
        timestamp_formatted: '00:45',
        directUrl: '/preview/frame_04_potatoes.jpg',
      },
    ],
  },
  {
    moment_id: 'm-3',
    stage_label: 'Spices added',
    timestamp_start: 72,
    timestamp_formatted: '01:12',
    ingredients: ['Turmeric', 'Kashmiri chili', 'salt'],
    quantities: ['½ tsp', '1 tsp', '~1 tsp'],
    evidence_frames: [
      {
        frame_id: 'f-3',
        timestamp: 72,
        timestamp_formatted: '01:12',
        directUrl: '/preview/frame_02_spices.jpg',
      },
    ],
  },
  {
    moment_id: 'm-4',
    stage_label: 'Simmering',
    timestamp_start: 100,
    timestamp_formatted: '01:40',
    evidence_frames: [
      {
        frame_id: 'f-4',
        timestamp: 100,
        timestamp_formatted: '01:40',
        directUrl: '/preview/frame_05_simmer.jpg',
      },
    ],
  },
  {
    moment_id: 'm-5',
    stage_label: 'Plating',
    timestamp_start: 124,
    timestamp_formatted: '02:04',
    ingredients: ['Fresh cilantro', 'ginger juliennes'],
    quantities: ['2 tbsp', '1 tbsp'],
    evidence_frames: [
      {
        frame_id: 'f-5',
        timestamp: 124,
        timestamp_formatted: '02:04',
        directUrl: '/preview/frame_03_plating.jpg',
      },
    ],
  },
];

const SAMPLE_PREVIEW_FOLLOWUPS = [
  {
    id: 'fu-preview-1',
    timestampSeconds: 45,
    timestampFormatted: '00:45',
    priority: 'medium',
    resolved: false,
    question: 'Confirm ghee amount added around 00:45',
    metadata: {
      spokenText: 'इतना सा घी',
      translationText: 'this much ghee',
      predictedEstimate: '~2–3 tbsp',
    },
  },
  {
    id: 'fu-preview-2',
    timestampSeconds: 72,
    timestampFormatted: '01:12',
    priority: 'medium',
    resolved: false,
    question: 'Confirm salt amount added around 01:12',
    metadata: {
      spokenText: 'थोड़ा सा नमक',
      translationText: 'a little salt',
      predictedEstimate: '~1 tsp',
    },
  },
];

function getPreviewMode() {
  if (typeof window === 'undefined') return null;
  const val = new URLSearchParams(window.location.search).get('preview');
  return val === 'recipe' || val === 'proof' ? val : null;
}

function createSessionId() {
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function CookingSession() {
  const previewMode = getPreviewMode();
  const isPreview = Boolean(previewMode);
  const [sessionId, setSessionId] = useState(createSessionId);
  const [recipeName, setRecipeName] = useState(
    isPreview ? 'Aloo Gobhi Masala' : ''
  );
  const [cookName, setCookName] = useState('');
  const [isSessionFinished, setIsSessionFinished] = useState(isPreview);
  const [activeTab, setActiveTab] = useState(
    previewMode === 'proof' ? 'proof' : 'recipe'
  ); // 'recipe' | 'proof'
  const [recipeLang, setRecipeLang] = useState('english'); // 'english' | 'hindi'
  const [inputMode, setInputMode] = useState('upload'); // 'upload' | 'live'
  const [uploadPhase, setUploadPhase] = useState('idle');
  const [uploadedVideoUrl, setUploadedVideoUrl] = useState(null);
  const [uploadedSegments, setUploadedSegments] = useState(
    isPreview ? SAMPLE_PREVIEW_TRANSCRIPT : []
  );
  const [targetTimestampSec, setTargetTimestampSec] = useState(
    previewMode === 'proof' ? 45 : null
  );
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [observations, setObservations] = useState(
    isPreview ? SAMPLE_PREVIEW_OBSERVATIONS : []
  );
  const [recipe, setRecipe] = useState(isPreview ? SAMPLE_PREVIEW_RECIPE : null);
  const [followUps, setFollowUps] = useState(
    isPreview ? SAMPLE_PREVIEW_FOLLOWUPS : []
  );
  const [analysisStatus, setAnalysisStatus] = useState(
    isPreview ? 'completed' : 'idle'
  );
  const [analysisError, setAnalysisError] = useState(null);

  const hasAttemptedAutoCameraRef = useRef(false);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const apiBaseUrl =
    import.meta.env.VITE_BACKEND_URL?.trim() || DEFAULT_API_BASE_URL;

  const handleVideoUrlChange = useCallback((nextUrl) => {
    setUploadedVideoUrl((prev) => {
      if (prev && prev !== nextUrl) {
        URL.revokeObjectURL(prev);
      }
      return nextUrl;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (uploadedVideoUrl) URL.revokeObjectURL(uploadedVideoUrl);
    };
  }, [uploadedVideoUrl]);

  const handleAudioClipSaved = useCallback(
    (clip) => {
      const currentSessionId = sessionIdRef.current;
      if (!currentSessionId || !clip?.blob) return;

      fetch(
        `${apiBaseUrl.replace(/\/$/, '')}/api/video-sessions/${encodeURIComponent(
          currentSessionId
        )}/audio`,
        {
          method: 'POST',
          headers: {
            'Content-Type': clip.mimeType || 'audio/webm',
            'x-clip-index': String(clip.clipIndex ?? 0),
            'x-mime-type': clip.mimeType || 'audio/webm',
          },
          body: clip.blob,
        }
      ).catch(() => {});
    },
    [apiBaseUrl]
  );

  const camera = useCamera();
  const audio = useAudioRecorder({ onClipSaved: handleAudioClipSaved });
  const transcription = useLiveTranscription();
  const videoRecorder = useVideoRecorder();

  const announce = useCallback((message) => {
    setLiveAnnouncement('');
    requestAnimationFrame(() => {
      setLiveAnnouncement(message);
    });
  }, []);

  useEffect(() => {
    if (inputMode === 'live' && !hasAttemptedAutoCameraRef.current) {
      hasAttemptedAutoCameraRef.current = true;
      camera.startCamera();
    }
  }, [camera.startCamera, inputMode]);

  useEffect(() => {
    const isUploadingOrTranscribing =
      inputMode === 'upload' &&
      (uploadPhase === 'uploading' || uploadPhase === 'transcribing');
    const shouldPoll =
      audio.isRecording ||
      isUploadingOrTranscribing ||
      (isSessionFinished &&
        (analysisStatus === 'processing' || analysisStatus === 'observing'));
    if (!shouldPoll) return undefined;

    let cancelled = false;
    const pollIntervalMs = isUploadingOrTranscribing
      ? 1500
      : isSessionFinished
        ? 2500
        : 6000;

    const pollResults = async () => {
      try {
        const res = await fetch(
          `${apiBaseUrl.replace(/\/$/, '')}/api/video-sessions/${encodeURIComponent(
            sessionId
          )}/results`
        );
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled) return;

        if (Array.isArray(data.transcript_segments)) {
          setUploadedSegments(data.transcript_segments);
        }
        if (Array.isArray(data.observations)) {
          setObservations(data.observations);
        }
        if (data.recipe) {
          setRecipe(data.recipe);
          const detectedTitle =
            data.recipe.english?.title || data.recipe.hindi?.title || '';
          if (detectedTitle) {
            setRecipeName((prev) => (prev.trim() ? prev : detectedTitle));
          }
        }
        if (Array.isArray(data.follow_ups)) {
          setFollowUps(data.follow_ups);
        }
        if (data.analysis_status) {
          setAnalysisStatus(data.analysis_status);
        }
        if (data.analysis_error) {
          setAnalysisError(data.analysis_error);
        }
      } catch {
        // Non-fatal
      }
    };

    pollResults();
    const timer = setInterval(pollResults, pollIntervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    analysisStatus,
    apiBaseUrl,
    audio.isRecording,
    inputMode,
    isSessionFinished,
    sessionId,
    uploadPhase,
  ]);

  const handleStartSession = useCallback(async () => {
    if (!camera.isCameraActive) {
      await camera.startCamera();
    }

    const { started, stream } = await audio.startRecording();
    if (started) {
      announce('Cooking session started.');
      if (stream) {
        transcription.startTranscription(
          stream,
          audio.getCurrentTimestampSeconds,
          sessionId
        );
      }
      const cameraStream = camera.getStream();
      if (cameraStream) {
        videoRecorder.startVideoRecording({
          sessionId,
          cameraStream,
          getTimestampSeconds: audio.getCurrentTimestampSeconds,
          recipeName,
          cookName: cookName || 'Chef',
        });
      }
    }
  }, [
    announce,
    audio,
    camera,
    cookName,
    recipeName,
    sessionId,
    transcription,
    videoRecorder,
  ]);

  const handlePauseSession = useCallback(() => {
    videoRecorder.stopVideoRecording();
    transcription.stopTranscription();
    audio.stopRecording();
    announce('Recording paused.');
  }, [announce, audio, transcription, videoRecorder]);

  const handleFinishSession = useCallback(async () => {
    setIsSessionFinished(true);
    setActiveTab('recipe');
    setAnalysisStatus('processing');
    setAnalysisError(null);

    transcription.stopTranscription();
    audio.finishAndRelease();
    camera.stopCamera();

    announce('Generating Hindi and English recipe from your recording.');

    const finalized = await videoRecorder.finalizeVideoSession(
      transcription.finalSegments,
      sessionId
    );
    if (!finalized) {
      setAnalysisStatus('idle');
    }
  }, [announce, audio, camera, sessionId, transcription, videoRecorder]);

  const handleSwitchMode = useCallback(
    (nextMode) => {
      if (nextMode === inputMode || audio.isRecording) return;
      setInputMode(nextMode);
      if (nextMode === 'upload') {
        camera.stopCamera();
      } else {
        camera.startCamera();
      }
    },
    [audio.isRecording, camera, inputMode]
  );

  const handleUploadComplete = useCallback(
    (result) => {
      setIsSessionFinished(true);
      setActiveTab('recipe');
      setAnalysisError(null);
      setAnalysisStatus(result?.analysis_status || 'processing');
      announce('Video uploaded. Generating recipe.');
    },
    [announce]
  );

  const handleStartNewSession = useCallback(() => {
    videoRecorder.resetVideoRecording();
    transcription.resetTranscription();
    audio.resetRecording();
    handleVideoUrlChange(null);
    setSessionId(createSessionId());
    setRecipeName('');
    setObservations([]);
    setRecipe(null);
    setFollowUps([]);
    setUploadedSegments([]);
    setUploadPhase('idle');
    setAnalysisStatus('idle');
    setAnalysisError(null);
    setTargetTimestampSec(null);
    setActiveTab('recipe');
    setIsSessionFinished(false);
    setInputMode('upload');
    camera.stopCamera();
    announce('Started a new recipe.');
  }, [
    announce,
    audio,
    camera,
    handleVideoUrlChange,
    transcription,
    videoRecorder,
  ]);

  const handleJumpToProof = useCallback((step) => {
    const sec =
      typeof step?.timestamp_sec === 'number' && Number.isFinite(step.timestamp_sec)
        ? step.timestamp_sec
        : 0;
    setTargetTimestampSec(sec);
    setActiveTab('proof');
  }, []);

  const activeRecipeData =
    (recipeLang === 'hindi' ? recipe?.hindi : recipe?.english) ||
    recipe?.english ||
    recipe?.hindi;

  const displayTitle = activeRecipeData?.title || recipeName || 'Recipe';

  const handleDownloadPdf = useCallback(() => {
    const prevTitle = document.title;
    document.title = `${displayTitle} - Andaaz Se`;
    window.print();
    setTimeout(() => {
      document.title = prevTitle;
    }, 500);
  }, [displayTitle]);

  const pendingFollowUpCount = followUps.filter((t) => !t.resolved).length;
  const activeTranscriptSegments =
    uploadedSegments.length > 0 ? uploadedSegments : transcription.finalSegments;

  const isPaused =
    !isSessionFinished && !audio.isRecording && audio.elapsedSeconds > 0;

  return (
    <>
      <Header
        showResultControls={isSessionFinished}
        activeTab={activeTab}
        lang={recipeLang}
        onLangChange={setRecipeLang}
        onDownloadPdf={handleDownloadPdf}
        onNewRecipe={handleStartNewSession}
        onBackToRecipe={() => setActiveTab('recipe')}
        onTabChange={setActiveTab}
        recipeTitle={displayTitle}
        pendingFollowUpCount={pendingFollowUpCount}
      />

      <main
        id="main-workspace"
        className="clean-main is-wide"
      >
        <div className="visually-hidden" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>

        {!isSessionFinished ? (
          inputMode === 'upload' ? (
            <div className="upload-oneview-shell">
              <div className="upload-hero-banner">
                <h1 className="upload-hero-title">
                  Turn any cooking video into a{' '}
                  <span className="upload-hero-accent">written recipe</span>
                </h1>
                <p className="upload-hero-subtitle">
                  Upload a clip in Hindi or English. Get clean measurements,
                  before &amp; after cooking cues, and synced video timestamps.
                </p>
              </div>

              <div className="upload-oneview-grid">
                <div className="upload-oneview-primary">
                  <VideoUploadPanel
                    key={sessionId}
                    sessionId={sessionId}
                    apiBaseUrl={apiBaseUrl}
                    recipeName={recipeName}
                    onRecipeNameChange={setRecipeName}
                    cookName={cookName}
                    onPhaseChange={setUploadPhase}
                    onUploadComplete={handleUploadComplete}
                    onVideoUrlChange={handleVideoUrlChange}
                    onSwitchToLive={() => handleSwitchMode('live')}
                    transcriptSegments={uploadedSegments}
                    hideHero
                  />
                </div>

                <aside className="upload-oneview-side" aria-label="Live Transcript">
                  <TranscriptPanel
                    cookName={cookName || 'Dadi'}
                    isRecording={
                      uploadPhase === 'uploading' || uploadPhase === 'transcribing'
                    }
                    connectionStatus={
                      uploadPhase === 'uploading'
                        ? 'connecting'
                        : uploadPhase === 'transcribing'
                          ? 'recording'
                          : uploadPhase === 'error'
                            ? 'error'
                            : 'disconnected'
                    }
                    error={null}
                    finalSegments={uploadedSegments}
                    partialText={
                      uploadPhase === 'transcribing' && uploadedSegments.length === 0
                        ? 'Extracting audio and streaming to Amazon Transcribe...'
                        : ''
                    }
                  />
                </aside>
              </div>
            </div>
          ) : (
            <div className="live-studio-wrap">
              <div className="live-studio-topbar">
                <button
                  type="button"
                  className="header-back-link"
                  onClick={() => handleSwitchMode('upload')}
                  disabled={audio.isRecording}
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                  <span>Back to upload</span>
                </button>
                <div className="live-studio-inputs">
                  <input
                    type="text"
                    className="clean-text-input is-compact"
                    value={recipeName}
                    onChange={(e) => setRecipeName(e.target.value)}
                    placeholder="Dish name (optional)"
                    aria-label="Dish name"
                    disabled={audio.isRecording}
                  />
                  <input
                    type="text"
                    className="clean-text-input is-compact"
                    value={cookName}
                    onChange={(e) => setCookName(e.target.value)}
                    placeholder="Cook name (optional)"
                    aria-label="Cook name"
                    disabled={audio.isRecording}
                  />
                </div>
              </div>

              <div className="studio-grid">
                <div className="studio-primary-col">
                  <CameraPreview
                    videoRef={camera.videoRef}
                    status={camera.status}
                    error={camera.error}
                    canSwitchCamera={camera.canSwitchCamera}
                    isRecording={audio.isRecording}
                    isPaused={isPaused}
                    elapsedSeconds={audio.elapsedSeconds}
                    isSessionFinished={isSessionFinished}
                    onStartCamera={camera.startCamera}
                    onSwitchCamera={camera.switchCamera}
                  />
                </div>

                <div className="studio-secondary-col">
                  <AudioRecorder
                    status={audio.status}
                    error={audio.error}
                    elapsedSeconds={audio.elapsedSeconds}
                    isRecording={audio.isRecording}
                    isPaused={isPaused}
                    isSessionFinished={isSessionFinished}
                    segments={audio.segments}
                    onStartRecording={handleStartSession}
                    onPauseRecording={handlePauseSession}
                    onStopSession={handleFinishSession}
                  />

                  <TranscriptPanel
                    cookName={cookName || 'Speaker'}
                    isRecording={audio.isRecording}
                    connectionStatus={transcription.connectionStatus}
                    error={transcription.error}
                    finalSegments={transcription.finalSegments}
                    partialText={transcription.partialText}
                  />
                </div>
              </div>

              <AutonomousTimeline
                sessionId={sessionId}
                apiBaseUrl={apiBaseUrl}
                observations={observations}
                analysisStatus={analysisStatus}
                isRecording={audio.isRecording}
              />

              <CookingControls
                isRecording={audio.isRecording}
                isPaused={isPaused}
                isAudioRequesting={audio.status === 'requesting'}
                isSessionFinished={isSessionFinished}
                onStartSession={handleStartSession}
                onFinishSession={handleFinishSession}
                onStartNewSession={handleStartNewSession}
              />
            </div>
          )
        ) : (
          <div className="result-workspace">
            {activeTab === 'recipe' && (
              <div className="result-tabs-bar" role="tablist" aria-label="Recipe views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'recipe'}
                  className="result-tab-btn is-active"
                  onClick={() => setActiveTab('recipe')}
                >
                  {recipeLang === 'hindi' ? 'रेसिपी' : 'Recipe'}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'proof'}
                  className="result-tab-btn"
                  onClick={() => setActiveTab('proof')}
                >
                  <span>{recipeLang === 'hindi' ? 'वीडियो और प्रमाण' : 'Video & Proof'}</span>
                  {pendingFollowUpCount > 0 && (
                    <span className="tab-count-badge">{pendingFollowUpCount}</span>
                  )}
                </button>
              </div>
            )}

            {activeTab === 'recipe' ? (
              <RecipeView
                sessionId={sessionId}
                apiBaseUrl={apiBaseUrl}
                recipeName={recipeName}
                cookName={cookName}
                lang={recipeLang}
                recipe={recipe}
                observations={observations}
                onRecipeChange={setRecipe}
                followUps={followUps}
                onFollowUpsChange={setFollowUps}
                analysisStatus={analysisStatus}
                analysisError={analysisError}
                onJumpToTimestamp={handleJumpToProof}
              />
            ) : (
              <VideoProofView
                sessionId={sessionId}
                apiBaseUrl={apiBaseUrl}
                cookName={cookName}
                lang={recipeLang}
                videoUrl={uploadedVideoUrl}
                recipe={recipe}
                observations={observations}
                transcriptSegments={activeTranscriptSegments}
                followUps={followUps}
                onFollowUpsChange={setFollowUps}
                onRecipeChange={setRecipe}
                activeTimestampSec={targetTimestampSec}
                onSelectTimestamp={setTargetTimestampSec}
              />
            )}
          </div>
        )}
      </main>
    </>
  );
}
