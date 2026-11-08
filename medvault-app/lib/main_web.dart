import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'app/app.dart';
import 'app/startup_screen.dart';
import 'core/database/web_database.dart';
import 'features/settings/data/appearance_preferences.dart';
import 'features/settings/data/reading_preferences.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  runApp(const _WebStartupGate());
}

class _WebStartupGate extends StatefulWidget {
  const _WebStartupGate();

  @override
  State<_WebStartupGate> createState() => _WebStartupGateState();
}

class _WebStartupGateState extends State<_WebStartupGate> {
  late final Future<_WebStartupData> _initialization = _initializeStartup();

  Future<_WebStartupData> _initializeStartup() async {
    final minimumVisibleDuration =
        Future<void>.delayed(const Duration(milliseconds: 1500));

    try {
      final preferences = await SharedPreferences.getInstance();
      await WebDatabase.open();

      final initialTheme = await loadInitialThemePreference(preferences);
      final initialReadingSize = await loadInitialReadingTextSize(preferences);

      final data = _WebStartupData(
        preferences: preferences,
        initialTheme: initialTheme,
        initialReadingSize: initialReadingSize,
      );

      await minimumVisibleDuration;
      return data;
    } catch (_) {
      await minimumVisibleDuration;
      rethrow;
    }
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<_WebStartupData>(
      future: _initialization,
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return MaterialApp(
            debugShowCheckedModeBanner: false,
            home: ClinicalCrumbsStartupScreen(
              errorMessage: snapshot.error.toString(),
            ),
          );
        }

        if (!snapshot.hasData) {
          return const MaterialApp(
            debugShowCheckedModeBanner: false,
            home: ClinicalCrumbsStartupScreen(),
          );
        }

        final data = snapshot.requireData;

        return ProviderScope(
          overrides: [
            appearancePreferencesProvider.overrideWith(
              (ref) => AppearancePreferencesController(
                preferences: data.preferences,
                initialPreference: data.initialTheme,
              ),
            ),
            readingPreferencesProvider.overrideWith(
              (ref) => ReadingPreferencesController(
                preferences: data.preferences,
                initialSize: data.initialReadingSize,
              ),
            ),
          ],
          child: const MedVaultApp(),
        );
      },
    );
  }
}

class _WebStartupData {
  const _WebStartupData({
    required this.preferences,
    required this.initialTheme,
    required this.initialReadingSize,
  });

  final SharedPreferences preferences;
  final AppThemePreference initialTheme;
  final AppReadingTextSize initialReadingSize;
}
