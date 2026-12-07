import { Component } from 'react'

/**
 * Keeps one broken page from taking down the whole app.
 *
 * NAYRO's AI features live behind the same React tree as Tasks, Calendar and
 * Files. Without this boundary a render error anywhere (for example a malformed
 * assistant response) unmounts the root and leaves a blank screen — which would
 * make the AI look like it broke the entire product. Each page gets its own
 * boundary keyed by view, so navigating away clears the error.
 */
export default class ErrorBoundary extends Component {
  state = { error: null }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error) {
    console.error('[nayro] page failed to render:', error?.message || error)
  }

  retry = () => this.setState({ error: null })

  render() {
    const { error } = this.state
    if (!error) return this.props.children

    return (
      <div className="card empty-state page-crash" role="alert">
        <span className="empty-emoji" aria-hidden="true">
          🛠️
        </span>
        <strong>صفحة {this.props.name || 'هاي'} ما تعرضتش توّا</strong>
        <p>
          بياناتك (المهام، المواعيد و الملفات) مازالت محفوظة. تنجم تعاود تجرّب، ولا ترجع للرئيسية و
          تكمّل خدمتك عادي.
        </p>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={this.props.onHome}>
            الرئيسية
          </button>
          <button type="button" className="btn btn-primary" onClick={this.retry}>
            عاود جرّب
          </button>
        </div>
      </div>
    )
  }
}
