/* Native HFS admin plugin tab.
 * The heavy Notes management renderer lives in admin.js and uses the scoped
 * admin-native.css styles. Registering the tab through HFS.admin makes it share
 * the real Installed tabs strip and the current admin theme with Radio,
 * FFmpeg-Governor and other native plugin pages.
 */
(function () {
    'use strict'
    if (!window.HFS || !HFS.admin || typeof HFS.admin.addPluginsTab !== 'function') return

    const { h, React } = HFS
    const { useEffect, useRef } = React

    function NotesAdminPage() {
        const hostRef = useRef(null)
        useEffect(() => {
            const host = hostRef.current
            if (!host || !window.NotesAdmin) return undefined
            const app = document.createElement('div')
            app.id = 'app'
            host.appendChild(app)
            window.NotesAdmin.mount(host)
            return () => {
                window.NotesAdmin.unmount(host)
                app.remove()
            }
        }, [])
        return h('div', { className: 'notes-admin-native', ref: hostRef })
    }

    HFS.admin.addPluginsTab({
        id: 'notes',
        label: 'Notes',
        component: NotesAdminPage,
    })
})()
