import 'package:flutter/material.dart';

import 'app_colors.dart';
import 'app_typography.dart';

/// Application-wide Material 3 themes built from MedVault design tokens.
class AppTheme {
  AppTheme._();

  static ThemeData get light {
    final colorScheme = ColorScheme.fromSeed(
      seedColor: AppColors.lightPrimary,
      brightness: Brightness.light,
    ).copyWith(
      primary: AppColors.lightPrimary,
      error: AppColors.error,
      surface: AppColors.lightSurface,
    );

    return ThemeData(
      brightness: Brightness.light,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: AppColors.lightBackground,
      textTheme: AppTypography.textTheme.apply(
        bodyColor: AppColors.lightText,
        displayColor: AppColors.lightText,
      ),
      dividerColor: AppColors.lightDivider,
      useMaterial3: true,
      appBarTheme: const AppBarTheme(
        backgroundColor: AppColors.lightBackground,
        foregroundColor: AppColors.lightText,
        elevation: 0,
        scrolledUnderElevation: 0,
      ),
      cardTheme: const CardTheme(
        color: AppColors.lightSurface,
        elevation: 0,
        margin: EdgeInsets.zero,
      ),
      inputDecorationTheme: const InputDecorationTheme(
        filled: true,
        fillColor: AppColors.lightSurface,
        border: OutlineInputBorder(
          borderSide: BorderSide(color: AppColors.lightDivider),
        ),
        enabledBorder: OutlineInputBorder(
          borderSide: BorderSide(color: AppColors.lightDivider),
        ),
      ),
    );
  }

  static ThemeData get dark {
    final colorScheme = ColorScheme.fromSeed(
      seedColor: AppColors.primary,
      brightness: Brightness.dark,
    ).copyWith(
      primary: AppColors.primary,
      error: AppColors.error,
      surface: AppColors.darkSurface,
    );

    return ThemeData(
      brightness: Brightness.dark,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: AppColors.darkBackground,
      textTheme: AppTypography.textTheme.apply(
        bodyColor: AppColors.darkText,
        displayColor: AppColors.darkText,
      ),
      dividerColor: AppColors.darkDivider,
      useMaterial3: true,
      appBarTheme: const AppBarTheme(
        backgroundColor: AppColors.darkBackground,
        foregroundColor: AppColors.darkText,
        elevation: 0,
        scrolledUnderElevation: 0,
      ),
      cardTheme: const CardTheme(
        color: AppColors.darkSurface,
        elevation: 0,
        margin: EdgeInsets.zero,
      ),
      inputDecorationTheme: const InputDecorationTheme(
        filled: true,
        fillColor: AppColors.darkSurface,
        border: OutlineInputBorder(
          borderSide: BorderSide(color: AppColors.darkDivider),
        ),
        enabledBorder: OutlineInputBorder(
          borderSide: BorderSide(color: AppColors.darkDivider),
        ),
      ),
    );
  }

  /// Editorial desktop/PWA themes. Native themes above remain unchanged.
  static ThemeData get webLight => _webTheme(brightness: Brightness.light);

  static ThemeData get webDark => _webTheme(brightness: Brightness.dark);

  static ThemeData _webTheme({required Brightness brightness}) {
    final isLight = brightness == Brightness.light;
    const ink = Color(0xFF0A0F14);
    const cream = Color(0xFFEADCC8);

    final background = isLight ? cream : ink;
    final surface = isLight ? const Color(0xFFF4EAD9) : const Color(0xFF111820);
    final foreground = isLight ? ink : cream;
    final secondary =
        isLight ? const Color(0xFF4A4538) : const Color(0xFFB5A994);
    final border = isLight ? const Color(0xFFD4C3A8) : const Color(0xFF1F2A33);
    final outline = isLight ? const Color(0xFFCDBB9F) : const Color(0xFF263441);
    final active = isLight ? const Color(0xFFD3C0A2) : const Color(0xFF1E2730);
    final accent = isLight ? const Color(0xFF5A4A30) : cream;

    final colorScheme = ColorScheme.fromSeed(
      seedColor: accent,
      brightness: brightness,
    ).copyWith(
      primary: accent,
      onPrimary: isLight ? Colors.white : ink,
      secondary: secondary,
      onSecondary: foreground,
      surface: surface,
      onSurface: foreground,
      outline: outline,
      outlineVariant: border,
      secondaryContainer: active,
      onSecondaryContainer: foreground,
      error: AppColors.error,
    );

    final baseTextTheme = AppTypography.textTheme.apply(
      fontFamily: 'Inter',
      bodyColor: foreground,
      displayColor: foreground,
    );

    return ThemeData(
      brightness: brightness,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: background,
      fontFamily: 'Inter',
      textTheme: baseTextTheme.copyWith(
        displayLarge:
            baseTextTheme.displayLarge?.copyWith(fontFamily: 'Fraunces'),
        displayMedium:
            baseTextTheme.displayMedium?.copyWith(fontFamily: 'Fraunces'),
        displaySmall:
            baseTextTheme.displaySmall?.copyWith(fontFamily: 'Fraunces'),
        headlineLarge:
            baseTextTheme.headlineLarge?.copyWith(fontFamily: 'Fraunces'),
        headlineMedium:
            baseTextTheme.headlineMedium?.copyWith(fontFamily: 'Fraunces'),
        headlineSmall:
            baseTextTheme.headlineSmall?.copyWith(fontFamily: 'Fraunces'),
      ),
      dividerColor: border,
      useMaterial3: true,
      appBarTheme: AppBarTheme(
        backgroundColor: background,
        foregroundColor: foreground,
        elevation: 0,
        scrolledUnderElevation: 0,
      ),
      cardTheme: CardTheme(
        color: surface,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(20),
          side: BorderSide(color: border),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: surface,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(color: outline),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(color: outline),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(color: accent, width: 1.5),
        ),
      ),
    );
  }
}
