// The top bar every signed-in page shares: tabs on the left, status and
// sign out on the right. There's no page title; the active tab says where
// you are.
function AppBar({ tabs, active, onSelect, label, children }) {
  return (
    <header className="app-bar">
      <div className="app-bar-inner">
        <nav className="app-tabs" aria-label={label}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className="app-tab"
              aria-current={active === tab.id ? "page" : undefined}
              onClick={() => onSelect?.(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
        <div className="app-bar-right">{children}</div>
      </div>
    </header>
  )
}

export default AppBar
