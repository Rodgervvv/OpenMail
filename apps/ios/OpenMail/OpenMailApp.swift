import SwiftUI

@main
struct OpenMailApp: App {
    @UIApplicationDelegateAdaptor(OpenMailAppDelegate.self) private var appDelegate
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .task {
                    await model.bootstrap()
                    BackgroundRefresh.scheduleNext()
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active {
                        BackgroundRefresh.scheduleNext()
                    }
                }
        }
    }
}
