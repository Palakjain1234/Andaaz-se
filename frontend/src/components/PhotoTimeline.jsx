import { Camera, Clock, Image as ImageIcon, Trash2 } from 'lucide-react';

const EXAMPLE_PLACEHOLDERS = [
  'e.g., Grated carrots',
  'e.g., Carrots roasting in ghee',
  'e.g., Carrots before adding milk',
  'e.g., Adding sugar and cardamom',
  'e.g., Final halwa texture',
];

export default function PhotoTimeline({
  photos,
  isCameraActive,
  isSessionFinished,
  onUpdateDescription,
  onDeletePhoto,
  onCaptureStage,
}) {
  return (
    <section
      className="card timeline-card"
      aria-labelledby="timeline-section-title"
    >
      <div className="card-header">
        <div className="card-title-group">
          <ImageIcon size={18} className="card-icon" aria-hidden="true" />
          <div>
            <h2 id="timeline-section-title" className="card-title">
              Captured Cooking Stages
            </h2>
            <p className="card-subtitle">
              Visual checkpoints saved with their recording timestamp
            </p>
          </div>
        </div>

        <span className="count-pill">
          {photos.length} {photos.length === 1 ? 'stage' : 'stages'}
        </span>
      </div>

      {photos.length === 0 ? (
        <div className="timeline-empty">
          <p className="timeline-empty-title">No cooking stages captured yet</p>
          <p className="timeline-empty-copy">
            Click <strong>Capture Cooking Stage</strong> whenever colour,
            texture, or an ingredient addition matters — like grated carrots,
            roasting in ghee, or right before adding milk.
          </p>
          {isCameraActive && !isSessionFinished && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onCaptureStage}
            >
              <Camera size={15} aria-hidden="true" />
              <span>Capture First Stage</span>
            </button>
          )}
        </div>
      ) : (
        <ol className="photo-grid" role="list">
          {photos.map((photo, index) => {
            const inputId = `stage-note-${photo.id}`;
            const placeholder =
              EXAMPLE_PLACEHOLDERS[index % EXAMPLE_PLACEHOLDERS.length];

            return (
              <li key={photo.id} className="photo-card">
                <div className="photo-frame">
                  <img
                    src={photo.dataUrl}
                    alt={
                      photo.description.trim()
                        ? `Cooking stage at ${photo.timestampFormatted}: ${photo.description.trim()}`
                        : `Cooking stage ${index + 1} captured at ${photo.timestampFormatted}`
                    }
                    className="photo-img"
                  />
                  <span className="photo-timestamp">
                    <Clock size={12} aria-hidden="true" />
                    <span>{photo.timestampFormatted}</span>
                  </span>
                </div>

                <div className="photo-body">
                  <div className="photo-meta-row">
                    <span className="stage-index">Stage {index + 1}</span>
                    <button
                      type="button"
                      className="btn-icon-delete"
                      onClick={() => onDeletePhoto(photo.id)}
                      aria-label={`Delete photo captured at ${photo.timestampFormatted}`}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="stage-input-group">
                    <label htmlFor={inputId} className="stage-label">
                      Stage note (optional)
                    </label>
                    <input
                      id={inputId}
                      type="text"
                      className="stage-input"
                      value={photo.description}
                      onChange={(e) =>
                        onUpdateDescription(photo.id, e.target.value)
                      }
                      placeholder={placeholder}
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
