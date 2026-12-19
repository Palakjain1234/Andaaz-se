import { useCallback, useEffect, useRef, useState } from 'react';
import { Video } from 'lucide-react';
import CameraPreview from '../components/CameraPreview.jsx';
import AudioRecorder from '../components/AudioRecorder.jsx';
import TranscriptPanel from '../components/TranscriptPanel.jsx';
import AutonomousTimeline from '../components/AutonomousTimeline.jsx';
import RecipeView from '../components/RecipeView.jsx';
import CookingControls from '../components/CookingControls.jsx';
import VideoUploadPanel from '../components/VideoUploadPanel.jsx';
import { useCamera } from '../hooks/useCamera.js';
import { useAudioRecorder } from '../hooks/useAudioRecorder.js';
import { useLiveTranscription } from '../hooks/useLiveTranscription.js';
import { useVideoRecorder } from '../hooks/useVideoRecorder.js';

const DEFAULT_API_BASE_URL = 'http://localhost:4000';

const SAMPLE_PREVIEW_RECIPE = {
  hindi: {
    title: 'दादी का गाजर का हलवा',
    summary: 'धीमी आंच पर देसी घी में भुनी लाल गाजर, गाढ़े दूध और इलायची-मेवे से बना पारंपरिक हलवा।',
    servings: '4–6 लोग',
    total_time: '45 मिनट',
    ingredients: [
      { name: 'कद्दूकस की हुई लाल गाजर', quantity: '1 किलो', clarified: true },
      { name: 'देसी घी', quantity: '3 बड़े चम्मच', clarified: false },
      { name: 'फुल क्रीम दूध', quantity: '1 लीटर', clarified: false },
      { name: 'चीनी', quantity: '½ कप (स्वादानुसार)', clarified: false },
      { name: 'हरी इलायची पाउडर', quantity: '½ छोटा चम्मच', clarified: false },
      { name: 'कटे हुए काजू और बादाम', quantity: '2 बड़े चम्मच', clarified: false },
      { name: 'किशमिश', quantity: '1 बड़ा चम्मच', clarified: false },
    ],
    steps: [
      {
        step_number: 1,
        timestamp_sec: 15,
        timestamp_formatted: '00:15',
        instruction: 'गाजर को अच्छे से धोकर छील लें और मोटे कद्दूकस से घिस लें। एक भारी तले की कड़ाही को मध्यम आंच पर गरम करें।',
        visual_cues: 'गाजर एक समान लच्छों में कद्दूकस हो जाए।',
      },
      {
        step_number: 2,
        timestamp_sec: 45,
        timestamp_formatted: '00:45',
        instruction: 'कड़ाही में देसी घी गरम करें। कद्दूकस की हुई गाजर डालें और मध्यम आंच पर 8–10 मिनट तक लगातार चलाते हुए भूनें जब तक गाजर नरम न हो जाए।',
        visual_cues: 'गाजर हल्की सिकुड़ जाए, रंग चमकदार नारंगी हो जाए और घी की खुशबू आने लगे।',
        original_speech_excerpts: [{ text: 'इतना सा घी डाल के गाजर को अच्छे से भून लो।' }],
      },
      {
        step_number: 3,
        timestamp_sec: 380,
        timestamp_formatted: '06:20',
        instruction: 'अब इसमें फुल क्रीम दूध डालें और उबाल आने दें। आंच को धीमा-मध्यम रखें और बीच-बीच में चलाते हुए दूध को गाढ़ा होने तक पकाएं (लगभग 20–25 मिनट)।',
        visual_cues: 'दूध आधा रह जाए और कड़ाही के किनारों पर हल्का मावा दिखने लगे।',
        original_speech_excerpts: [{ text: 'देखो ऐसा रंग आ जाए तब दूध डालना है।' }],
      },
      {
        step_number: 4,
        timestamp_sec: 540,
        timestamp_formatted: '09:00',
        instruction: 'जब दूध लगभग सूख जाए, तब चीनी डालें और अच्छी तरह मिलाएं। चीनी डालने के बाद हलवा थोड़ा पानी छोड़ेगा, इसलिए 5–7 मिनट और भूनें।',
        visual_cues: 'हलवा कड़ाही के किनारे छोड़ने लगे और ऊपर हल्का घी चमकने लगे।',
      },
      {
        step_number: 5,
        timestamp_sec: 630,
        timestamp_formatted: '10:30',
        instruction: 'इलायची पाउडर, कटे हुए काजू-बादाम और किशमिश डालकर 2 मिनट मिलाएं। गैस बंद करें और गरमागरम परोसें।',
        visual_cues: 'हलवा रसीला, चमकदार और अच्छी तरह बंधा हुआ दिखे।',
      },
    ],
    tips: [
      'तेज़ आंच पर दूध न सुखाएं, वरना हलवा नीचे लग सकता है।',
      'ताज़ी लाल सर्दियों की गाजर से हलवे का रंग और स्वाद सबसे अच्छा आता है।',
    ],
    uncertainties: ['चीनी की सटीक मात्रा गाजर की मिठास के अनुसार कम या ज्यादा हो सकती है।'],
  },
  english: {
    title: "Dadi's Gajar ka Halwa",
    summary: 'Classic slow-cooked carrot pudding made with grated red carrots, desi ghee, full-cream milk, cardamom, and toasted nuts.',
    servings: '4–6 servings',
    total_time: '45 mins',
    ingredients: [
      { name: 'Grated red carrots', quantity: '1 kg', clarified: true },
      { name: 'Desi ghee', quantity: '3 tbsp', clarified: false },
      { name: 'Full-cream milk', quantity: '1 litre', clarified: false },
      { name: 'Sugar', quantity: '1/2 cup (to taste)', clarified: false },
      { name: 'Green cardamom powder', quantity: '1/2 tsp', clarified: false },
      { name: 'Chopped cashews & almonds', quantity: '2 tbsp', clarified: false },
      { name: 'Raisins', quantity: '1 tbsp', clarified: false },
    ],
    steps: [
      {
        step_number: 1,
        timestamp_sec: 15,
        timestamp_formatted: '00:15',
        instruction: 'Wash, peel, and coarsely grate the red carrots. Set a heavy-bottomed kadhai or Dutch oven over medium heat.',
        visual_cues: 'Evenly grated carrot shreds with excess surface moisture patted dry.',
      },
      {
        step_number: 2,
        timestamp_sec: 45,
        timestamp_formatted: '00:45',
        instruction: 'Melt the desi ghee in the kadhai, add the grated carrots, and sauté on medium heat for 8–10 minutes, stirring frequently until softened.',
        visual_cues: 'Carrots shrink slightly, turn glossy bright orange, and release a sweet roasted aroma.',
        original_speech_excerpts: [
          {
            text: 'इतना सा घी डाल के गाजर को अच्छे से भून लो।',
            translation: 'Add this much ghee and roast the carrots well.',
          },
        ],
      },
      {
        step_number: 3,
        timestamp_sec: 380,
        timestamp_formatted: '06:20',
        instruction: 'Pour in the full-cream milk and bring to a gentle boil. Lower to medium-low heat and simmer for 20–25 minutes, stirring occasionally so the milk reduces evenly.',
        visual_cues: 'Milk reduces by more than half and soft khoya-like granules form along the edges.',
        original_speech_excerpts: [
          {
            text: 'देखो ऐसा रंग आ जाए तब दूध डालना है।',
            translation: 'Look, once it reaches this color, add the milk.',
          },
        ],
      },
      {
        step_number: 4,
        timestamp_sec: 540,
        timestamp_formatted: '09:00',
        instruction: 'Once the milk is mostly absorbed, stir in the sugar. The mixture will loosen briefly—keep cooking and stirring for 5–7 minutes until thick again.',
        visual_cues: 'Halwa pulls away cleanly from the sides of the pan with a light sheen of ghee.',
      },
      {
        step_number: 5,
        timestamp_sec: 630,
        timestamp_formatted: '10:30',
        instruction: 'Fold in the cardamom powder, chopped cashews, almonds, and raisins. Cook for 2 more minutes, then turn off the heat and serve warm.',
        visual_cues: 'Rich, moist, glossy texture with fragrant cardamom and nuts distributed throughout.',
      },
    ],
    tips: [
      'Avoid high flame while reducing milk so the base does not scorch.',
      'Sweet winter red carrots give the best natural color and flavor.',
    ],
    uncertainties: ['Exact sugar sweetness depends on how sweet the carrots are.'],
  },
};

function isRecipePreviewMode() {
  return (
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('preview') === 'recipe'
  );
}

function createSessionId() {
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function CookingSession() {
  const previewMode = isRecipePreviewMode();
  const [sessionId, setSessionId] = useState(createSessionId);
  const [recipeName, setRecipeName] = useState(
    previewMode ? 'Gajar ka Halwa' : ''
  );
  const [cookName, setCookName] = useState('Dadi');
  const [isSessionFinished, setIsSessionFinished] = useState(previewMode);
  const [inputMode, setInputMode] = useState('upload'); // 'upload' (default) | 'live'
  const [uploadPhase, setUploadPhase] = useState('idle'); // 'idle' | 'uploading' | 'transcribing' | 'done' | 'error'
  const [uploadedSegments, setUploadedSegments] = useState([]);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [observations, setObservations] = useState([]);
  const [recipe, setRecipe] = useState(previewMode ? SAMPLE_PREVIEW_RECIPE : null);
  const [followUps, setFollowUps] = useState([]);
  const [analysisStatus, setAnalysisStatus] = useState(previewMode ? 'completed' : 'idle'); // 'idle' | 'observing' | 'processing' | 'completed' | 'failed'
  const [analysisError, setAnalysisError] = useState(null);

  const hasAttemptedAutoCameraRef = useRef(false);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const apiBaseUrl =
    import.meta.env.VITE_BACKEND_URL?.trim() || DEFAULT_API_BASE_URL;

  const handleAudioClipSaved = useCallback(
    (clip) => {
      const currentSessionId = sessionIdRef.current;
      if (!currentSessionId || !clip?.blob) return;

      // Automatically preserve original recorded audio on backend as evidence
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
      ).catch(() => {
        // Non-fatal: clip remains available locally in browser memory
      });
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

  // Request camera permission automatically when in live mode
  useEffect(() => {
    if (inputMode === 'live' && !hasAttemptedAutoCameraRef.current) {
      hasAttemptedAutoCameraRef.current = true;
      camera.startCamera();
    }
  }, [camera.startCamera, inputMode]);

  // Automatically poll backend for live transcripts (during upload), autonomous observations & final bilingual recipe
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
        // Non-fatal: never interrupt cooking session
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
    // Ensure camera is active as part of unified session setup
    if (!camera.isCameraActive) {
      await camera.startCamera();
    }

    const { started, stream } = await audio.startRecording();
    if (started) {
      announce(
        'Cooking session started. Audio, video, transcription, and visual observations are running automatically.'
      );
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
          cookName,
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
    announce(
      'Recording paused while dish simmers or boils. Click Resume Recording whenever you are ready.'
    );
  }, [announce, audio, transcription, videoRecorder]);

  const handleFinishSession = useCallback(async () => {
    setIsSessionFinished(true);
    setAnalysisStatus('processing');
    setAnalysisError(null);

    transcription.stopTranscription();
    audio.finishAndRelease();
    camera.stopCamera();

    announce(
      'Cooking session finished. Automatically generating Hindi and English recipe from your recording.'
    );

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
        announce('Switched to Upload Video mode.');
      } else {
        camera.startCamera();
        announce('Switched to Live Recording mode.');
      }
    },
    [announce, audio.isRecording, camera, inputMode]
  );

  const handleUploadComplete = useCallback(
    (result) => {
      setIsSessionFinished(true);
      setAnalysisError(null);
      setAnalysisStatus(result?.analysis_status || 'processing');
      announce('Video uploaded. Automatically generating your recipe below.');
    },
    [announce]
  );

  const handleStartNewSession = useCallback(() => {
    videoRecorder.resetVideoRecording();
    transcription.resetTranscription();
    audio.resetRecording();
    setSessionId(createSessionId());
    setRecipeName('');
    setObservations([]);
    setRecipe(null);
    setFollowUps([]);
    setUploadedSegments([]);
    setUploadPhase('idle');
    setAnalysisStatus('idle');
    setAnalysisError(null);
    setIsSessionFinished(false);
    if (inputMode === 'live') {
      camera.startCamera();
    }
    announce('Started a new cooking session.');
  }, [announce, audio, camera, inputMode, transcription, videoRecorder]);

  const isPaused =
    !isSessionFinished && !audio.isRecording && audio.elapsedSeconds > 0;

  const sessionSubtitle = isSessionFinished
    ? 'Session finished — recipe ready below'
    : audio.isRecording
      ? 'Hands-free documentation in progress...'
      : isPaused
        ? 'Paused while dish simmers or boils...'
        : 'Ready for hands-free cooking documentation';

  return (
    <main className="session-main">
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {/* Blush Cooking Session Banner matching the mobile mockup */}
      <section
        className="session-banner-card"
        aria-labelledby="cooking-session-heading"
      >
        <div className="session-banner-left">
          <div className="session-banner-icon" aria-hidden="true">
            <Video size={20} />
          </div>
          <div className="session-banner-copy">
            <h1
              id="cooking-session-heading"
              tabIndex={-1}
              className="session-banner-title"
            >
              Cooking Session
            </h1>
            <p className="session-banner-subtitle">{sessionSubtitle}</p>
          </div>
        </div>

        {/* Compact inline dish & cook fields on desktop, tidy row below on mobile */}
        <div className="session-banner-fields">
          <input
            id="recipe-name-input"
            type="text"
            className="banner-mini-input"
            aria-label="Recipe Name"
            value={recipeName}
            onChange={(e) => setRecipeName(e.target.value)}
            placeholder="Auto-detect dish (optional)"
            disabled={isSessionFinished || audio.isRecording}
          />
          <input
            id="cook-name-input"
            type="text"
            className="banner-mini-input is-cook"
            aria-label="Cook's Name"
            value={cookName}
            onChange={(e) => setCookName(e.target.value)}
            placeholder="Cook"
            disabled={isSessionFinished || audio.isRecording}
          />
        </div>

        <svg
          className="session-banner-rays"
          viewBox="0 0 36 44"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M8 8L18 15M4 22H16M8 36L18 29M18 4L24 12M18 40L24 32"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
      </section>

      {/* Input Mode Switch — Upload Video prioritized first */}
      {!isSessionFinished && !audio.isRecording && (
        <fieldset className="mode-switch">
          <legend className="visually-hidden">Choose how to provide the cooking video</legend>
          <div className="mode-switch-options">
            <label className="mode-option">
              <input
                type="radio"
                name="inputMode"
                value="upload"
                className="visually-hidden"
                checked={inputMode === 'upload'}
                onChange={() => handleSwitchMode('upload')}
              />
              <span className="mode-option-label">Upload Video</span>
            </label>
            <label className="mode-option">
              <input
                type="radio"
                name="inputMode"
                value="live"
                className="visually-hidden"
                checked={inputMode === 'live'}
                onChange={() => handleSwitchMode('live')}
              />
              <span className="mode-option-label">Live Recording</span>
            </label>
          </div>
        </fieldset>
      )}

      {/* Automatically Generated Bilingual Recipe + Post-Session Follow-Up Q&A */}
      {isSessionFinished && (
        <RecipeView
          sessionId={sessionId}
          apiBaseUrl={apiBaseUrl}
          recipeName={recipeName}
          cookName={cookName}
          recipe={recipe}
          onRecipeChange={setRecipe}
          followUps={followUps}
          onFollowUpsChange={setFollowUps}
          analysisStatus={analysisStatus}
          analysisError={analysisError}
        />
      )}

      {inputMode === 'upload' ? (
        /* Same 2-column studio layout as Live Recording: Upload Video on left + Live Transcript on right */
        <div className="studio-grid">
          <div className="studio-primary-col">
            <VideoUploadPanel
              key={sessionId}
              sessionId={sessionId}
              apiBaseUrl={apiBaseUrl}
              recipeName={recipeName}
              cookName={cookName}
              onPhaseChange={setUploadPhase}
              onUploadComplete={handleUploadComplete}
            />
          </div>

          <div className="studio-secondary-col">
            <TranscriptPanel
              cookName={cookName}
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
                  ? 'Extracting audio and streaming to Amazon Transcribe (hi-IN)...'
                  : ''
              }
            />
          </div>
        </div>
      ) : (
        /* Mobile: exact vertical stack; Desktop: 2-column studio grid */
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
              cookName={cookName}
              isRecording={audio.isRecording}
              connectionStatus={transcription.connectionStatus}
              error={transcription.error}
              finalSegments={transcription.finalSegments}
              partialText={transcription.partialText}
            />
          </div>
        </div>
      )}

      {/* Curated Key Cooking Moments Strip / Grid */}
      <AutonomousTimeline
        sessionId={sessionId}
        apiBaseUrl={apiBaseUrl}
        observations={observations}
        analysisStatus={analysisStatus}
        isRecording={audio.isRecording}
      />

      {/* Bottom Hero CTA + No Manual Photo Capture Note */}
      {(inputMode === 'live' || isSessionFinished) && (
        <CookingControls
          isRecording={audio.isRecording}
          isPaused={isPaused}
          isAudioRequesting={audio.status === 'requesting'}
          isSessionFinished={isSessionFinished}
          onStartSession={handleStartSession}
          onFinishSession={handleFinishSession}
          onStartNewSession={handleStartNewSession}
        />
      )}
    </main>
  );
}
