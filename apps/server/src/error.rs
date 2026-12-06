use axum::{
    Json,
    http::{HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use mkvo_contracts::ApiErrorCode;
use mkvo_runtime::RuntimeError;
use tracing::{debug, error, warn};

use crate::request_id::{CORRELATION_ID_HEADER, REQUEST_CORRELATION_ID};

#[derive(Debug)]
pub struct HttpError {
    error: RuntimeError,
    expected_miss: bool,
}

impl From<RuntimeError> for HttpError {
    fn from(error: RuntimeError) -> Self {
        Self {
            error,
            expected_miss: false,
        }
    }
}

impl HttpError {
    /// For a route whose 404 is a normal answer, such as a title with no local poster.
    pub fn expected_not_found(error: RuntimeError) -> Self {
        let expected_miss = error.code == ApiErrorCode::NotFound;
        Self {
            error,
            expected_miss,
        }
    }
}

impl IntoResponse for HttpError {
    fn into_response(self) -> Response {
        let mut error = self.error;
        if let Ok(correlation_id) = REQUEST_CORRELATION_ID.try_with(Clone::clone)
            && let Ok(correlation_id) = correlation_id.parse()
        {
            error.correlation_id = correlation_id;
        }
        let status = status_for_code(error.code);
        if status.is_server_error() {
            error!(
                correlation_id = %error.correlation_id,
                code = ?error.code,
                retryable = error.retryable,
                message = %error.message,
                "runtime request failed"
            );
        } else if error.code == ApiErrorCode::CredentialRejected {
            // The runtime logs a refused key once, naming the server; not per poster.
            debug!(
                correlation_id = %error.correlation_id,
                message = %error.message,
                "media server credential rejected"
            );
        } else if self.expected_miss {
            debug!(
                correlation_id = %error.correlation_id,
                message = %error.message,
                "runtime request found nothing"
            );
        } else {
            warn!(
                correlation_id = %error.correlation_id,
                code = ?error.code,
                message = %error.message,
                "runtime request rejected"
            );
        }

        let correlation_id = HeaderValue::from_str(&error.correlation_id.to_string())
            .expect("a runtime correlation UUID is always a valid HTTP header value");
        let mut response = (status, Json(error)).into_response();
        response
            .headers_mut()
            .insert(CORRELATION_ID_HEADER.clone(), correlation_id);
        response
    }
}

const fn status_for_code(code: ApiErrorCode) -> StatusCode {
    match code {
        ApiErrorCode::InvalidRequest => StatusCode::BAD_REQUEST,
        ApiErrorCode::UnauthorizedPath => StatusCode::FORBIDDEN,
        ApiErrorCode::NotFound => StatusCode::NOT_FOUND,
        ApiErrorCode::Conflict
        | ApiErrorCode::PlanStale
        | ApiErrorCode::PlanTampered
        | ApiErrorCode::JobCanceled => StatusCode::CONFLICT,
        ApiErrorCode::PlanExpired => StatusCode::GONE,
        // Not 401 (that is this app's own login) and not 5xx (nothing is down).
        ApiErrorCode::CredentialRejected | ApiErrorCode::CredentialInsufficient => {
            StatusCode::FAILED_DEPENDENCY
        }
        ApiErrorCode::ToolUnavailable
        | ApiErrorCode::ProviderUnavailable
        | ApiErrorCode::CacheUnavailable => StatusCode::SERVICE_UNAVAILABLE,
        ApiErrorCode::RateLimited => StatusCode::TOO_MANY_REQUESTS,
        ApiErrorCode::JobFailed | ApiErrorCode::Internal => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_runtime_codes_to_http_statuses() {
        assert_eq!(
            status_for_code(ApiErrorCode::InvalidRequest),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            status_for_code(ApiErrorCode::UnauthorizedPath),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            status_for_code(ApiErrorCode::NotFound),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            status_for_code(ApiErrorCode::Conflict),
            StatusCode::CONFLICT
        );
        assert_eq!(status_for_code(ApiErrorCode::PlanExpired), StatusCode::GONE);
        assert_eq!(
            status_for_code(ApiErrorCode::ToolUnavailable),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            status_for_code(ApiErrorCode::CredentialRejected),
            StatusCode::FAILED_DEPENDENCY
        );
        assert_eq!(
            status_for_code(ApiErrorCode::CredentialInsufficient),
            StatusCode::FAILED_DEPENDENCY
        );
        assert_eq!(
            status_for_code(ApiErrorCode::RateLimited),
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(
            status_for_code(ApiErrorCode::Internal),
            StatusCode::INTERNAL_SERVER_ERROR
        );
    }

    fn warn_output(error: HttpError) -> String {
        let buffer = std::sync::Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
        let writer = buffer.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::WARN)
            .with_writer(move || BufferWriter(writer.clone()))
            .finish();
        tracing::subscriber::with_default(subscriber, || {
            let _ = error.into_response();
        });
        String::from_utf8(buffer.lock().unwrap().clone()).unwrap()
    }

    struct BufferWriter(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

    impl std::io::Write for BufferWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn only_an_expected_not_found_skips_the_warning() {
        let not_found = || RuntimeError::not_found("no poster");
        assert_eq!(warn_output(HttpError::expected_not_found(not_found())), "");
        assert!(warn_output(not_found().into()).contains("runtime request rejected"));
        assert!(
            warn_output(HttpError::expected_not_found(RuntimeError::invalid("bad")))
                .contains("runtime request rejected")
        );
    }
}
