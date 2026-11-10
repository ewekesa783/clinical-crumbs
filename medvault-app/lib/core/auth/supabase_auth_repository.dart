import 'package:supabase_flutter/supabase_flutter.dart';

/// Small interface that keeps authentication logic independently testable.
abstract interface class AuthClient {
  User? get currentUser;
  Session? get currentSession;
  Stream<AuthState> get onAuthStateChange;

  Future<AuthResponse> signUp({
    String? email,
    required String password,
  });

  Future<AuthResponse> signInWithPassword({
    String? email,
    required String password,
  });

  Future<bool> signInWithGoogle({required String redirectTo});

  Future<void> signOut();

  Future<void> resetPasswordForEmail(String email);
}

/// Production adapter around the Supabase client.
class SupabaseAuthClientAdapter implements AuthClient {
  SupabaseAuthClientAdapter(SupabaseClient client) : _auth = client.auth;

  final GoTrueClient _auth;

  @override
  User? get currentUser => _auth.currentUser;

  @override
  Session? get currentSession => _auth.currentSession;

  @override
  Stream<AuthState> get onAuthStateChange => _auth.onAuthStateChange;

  @override
  Future<AuthResponse> signUp({
    String? email,
    required String password,
  }) {
    return _auth.signUp(email: email, password: password);
  }

  @override
  Future<AuthResponse> signInWithPassword({
    String? email,
    required String password,
  }) {
    return _auth.signInWithPassword(email: email, password: password);
  }

  @override
  Future<bool> signInWithGoogle({required String redirectTo}) {
    return _auth.signInWithOAuth(
      OAuthProvider.google,
      redirectTo: redirectTo,
      authScreenLaunchMode: LaunchMode.externalApplication,
    );
  }

  @override
  Future<void> signOut() => _auth.signOut();

  @override
  Future<void> resetPasswordForEmail(String email) {
    return _auth.resetPasswordForEmail(email);
  }
}

/// Authentication operations backed by an injectable client.
class SupabaseAuthRepository {
  SupabaseAuthRepository(this._auth);

  static const googleRedirectUri = 'clinicalcrumbs://login-callback/';

  final AuthClient _auth;

  User? get currentUser => _auth.currentUser;

  Session? get currentSession => _auth.currentSession;

  Stream<AuthState> get authStateChanges => _auth.onAuthStateChange;

  Future<AuthResponse> signUp({
    required String email,
    required String password,
  }) {
    return _auth.signUp(
      email: email.trim().toLowerCase(),
      password: password,
    );
  }

  Future<AuthResponse> signIn({
    required String email,
    required String password,
  }) {
    return _auth.signInWithPassword(
      email: email.trim().toLowerCase(),
      password: password,
    );
  }

  Future<bool> signInWithGoogle() {
    return _auth.signInWithGoogle(
      redirectTo: googleRedirectUri,
    );
  }

  Future<void> signOut() => _auth.signOut();

  Future<void> sendPasswordResetEmail(String email) {
    return _auth.resetPasswordForEmail(email.trim().toLowerCase());
  }
}
